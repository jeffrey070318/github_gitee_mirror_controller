import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const requiredVariables = [
  "GH_PAT",
  "GITEE_TOKEN",
  "GITEE_USERNAME",
  "GITEE_OWNER",
];

for (const variable of requiredVariables) {
  if (!process.env[variable]) {
    throw new Error(`Missing required secret: ${variable}`);
  }
}

const githubToken = process.env.GH_PAT;
const giteeToken = process.env.GITEE_TOKEN;
const giteeUsername = process.env.GITEE_USERNAME;
const giteeOwner = process.env.GITEE_OWNER;
const gitCommandTimeoutMs = 90 * 60 * 1000;
const apiTimeoutMs = 60 * 1000;

const githubAuthorization = basicAuthorization("x-access-token", githubToken);
const giteeAuthorization = basicAuthorization(giteeUsername, giteeToken);

function basicAuthorization(username, password) {
  return `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`;
}

function runGit(
  args,
  { cwd, authorization, authorizationUrl, capture = false } = {},
) {
  const authorizationKey = authorizationUrl
    ? `http.${authorizationUrl}/.extraheader`
    : "http.extraHeader";
  const gitArgs = authorization
    ? ["-c", `${authorizationKey}=Authorization: ${authorization}`, ...args]
    : args;

  const result = spawnSync("git", gitArgs, {
    cwd,
    encoding: "utf8",
    timeout: gitCommandTimeoutMs,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    stdio: capture ? ["ignore", "pipe", "pipe"] : ["ignore", "inherit", "pipe"],
  });

  if (result.error?.code === "ETIMEDOUT") {
    throw new Error("git command timed out after 90 minutes");
  }

  if (result.error) {
    throw result.error;
  }

  if (result.status !== 0) {
    const detail = result.stderr?.trim();
    throw new Error(detail || `git exited with status ${result.status}`);
  }

  return result.stdout ?? "";
}

async function githubRequest(url) {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(apiTimeoutMs),
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${githubToken}`,
      "X-GitHub-Api-Version": "2022-11-28",
    },
  });

  if (!response.ok) {
    throw new Error(`GitHub API returned ${response.status}: ${await response.text()}`);
  }

  return response.json();
}

async function listGithubRepositories() {
  const repositories = [];

  for (let page = 1; ; page += 1) {
    const url = new URL("https://api.github.com/user/repos");
    url.searchParams.set("affiliation", "owner");
    url.searchParams.set("visibility", "all");
    url.searchParams.set("sort", "full_name");
    url.searchParams.set("direction", "asc");
    url.searchParams.set("per_page", "100");
    url.searchParams.set("page", String(page));

    const batch = await githubRequest(url);
    repositories.push(...batch);

    if (batch.length < 100) {
      return repositories;
    }
  }
}

function giteeApiUrl(repositoryName) {
  return `https://gitee.com/api/v5/repos/${encodeURIComponent(giteeOwner)}/${encodeURIComponent(repositoryName)}`;
}

function giteeRepositoryName(githubName) {
  let name = githubName.replace(/^[-_]+/, "repo-").replace(/[-_]+$/, "");

  if (name.length < 2) {
    name = `${name || "repo"}-mirror`;
  }

  return name;
}

async function ensureGiteeRepository(repository, giteeName) {
  const getUrl = new URL(giteeApiUrl(giteeName));
  getUrl.searchParams.set("access_token", giteeToken);

  const existing = await fetch(getUrl, {
    signal: AbortSignal.timeout(apiTimeoutMs),
  });
  if (existing.ok) {
    return false;
  }

  if (existing.status !== 404) {
    throw new Error(`Gitee lookup returned ${existing.status}: ${await existing.text()}`);
  }

  const body = new URLSearchParams({
    access_token: giteeToken,
    name: giteeName,
    description: (repository.description ?? "").slice(0, 255),
    private: String(repository.private),
    auto_init: "false",
  });

  const created = await fetch("https://gitee.com/api/v5/user/repos", {
    method: "POST",
    body,
    signal: AbortSignal.timeout(apiTimeoutMs),
  });

  if (!created.ok) {
    throw new Error(`Gitee create returned ${created.status}: ${await created.text()}`);
  }

  return true;
}

function listRemoteRefs(url, authorization, authorizationUrl, cwd) {
  return runGit(["ls-remote", "--heads", "--tags", url], {
    authorization,
    authorizationUrl,
    cwd,
    capture: true,
  })
    .trim()
    .split("\n")
    .filter(Boolean)
    .sort()
    .join("\n");
}

async function mirrorRepository(repository, rootDirectory) {
  console.log(`\n[${repository.full_name}]`);

  const giteeName = giteeRepositoryName(repository.name);
  if (giteeName !== repository.name) {
    console.log(`  Gitee name: ${giteeName}`);
  }

  const created = await ensureGiteeRepository(repository, giteeName);
  if (created) {
    console.log("  Created the Gitee repository");
  }

  const githubUrl = repository.clone_url;
  const giteeUrl = `https://gitee.com/${giteeOwner}/${giteeName}.git`;
  const githubRefs = listRemoteRefs(
    githubUrl,
    githubAuthorization,
    "https://github.com",
    rootDirectory,
  );
  const giteeRefs = listRemoteRefs(
    giteeUrl,
    giteeAuthorization,
    "https://gitee.com",
    rootDirectory,
  );

  if (githubRefs === giteeRefs) {
    console.log("  Already up to date");
    return;
  }

  const repositoryDirectory = join(rootDirectory, `${repository.id}.git`);
  runGit(["clone", "--mirror", githubUrl, repositoryDirectory], {
    authorization: githubAuthorization,
    authorizationUrl: "https://github.com",
    cwd: rootDirectory,
  });

  runGit(
    [
      "push",
      "--prune",
      giteeUrl,
      "+refs/heads/*:refs/heads/*",
      "+refs/tags/*:refs/tags/*",
    ],
    {
      cwd: repositoryDirectory,
      authorization: giteeAuthorization,
      authorizationUrl: "https://gitee.com",
    },
  );

  console.log("  Synchronized branches and tags");
}

const repositories = await listGithubRepositories();
const rootDirectory = await mkdtemp(join(tmpdir(), "github-gitee-mirror-"));
const failures = [];

console.log(`Found ${repositories.length} GitHub repositories owned by this account.`);

try {
  for (const repository of repositories) {
    try {
      await mirrorRepository(repository, rootDirectory);
    } catch (error) {
      failures.push(repository.full_name);
      console.error(`  Failed: ${error.message}`);
    }
  }
} finally {
  await rm(rootDirectory, { recursive: true, force: true });
}

if (failures.length > 0) {
  throw new Error(`Failed to mirror ${failures.length} repositories: ${failures.join(", ")}`);
}

console.log(`\nSuccessfully checked all ${repositories.length} repositories.`);
