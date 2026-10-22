import { describe, expect, test } from "bun:test";
import {
  credentialMutationReason,
  GH_AUTH_MUTATION_REASON,
  GIT_GLOBAL_CONFIG_REASON,
  isGhAuthMutation,
  isGlobalGitConfigWrite,
  isSshAddUnlock,
  SSH_ADD_UNLOCK_REASON,
} from "../credential-guard";

describe("isGlobalGitConfigWrite", () => {
  test("blocks global/system-scope mutations", () => {
    expect(
      isGlobalGitConfigWrite(
        "git config --global credential.https://github.com.helper osxkeychain",
      ),
    ).toBe(true);
    expect(
      isGlobalGitConfigWrite(
        "git config --global --remove-section credential.https://gist.github.com",
      ),
    ).toBe(true);
    expect(isGlobalGitConfigWrite("git config --system core.autocrlf input")).toBe(true);
    expect(isGlobalGitConfigWrite("git config credential.helper cache --global")).toBe(true);
    expect(isGlobalGitConfigWrite("git config --global --unset user.name")).toBe(true);
    expect(isGlobalGitConfigWrite("git -c foo=bar config --global user.name x")).toBe(true);
  });

  test("allows reads and repo-local writes", () => {
    expect(isGlobalGitConfigWrite("git config --get user.name")).toBe(false);
    expect(isGlobalGitConfigWrite("git config --global --get user.name")).toBe(false);
    expect(isGlobalGitConfigWrite("git config --global --list")).toBe(false);
    expect(isGlobalGitConfigWrite("git config --get-all credential.helper")).toBe(false);
    expect(isGlobalGitConfigWrite("git config --get-regexp '^credential\\.'")).toBe(false);
    expect(isGlobalGitConfigWrite("git config user.name")).toBe(false); // single-positional read
    expect(isGlobalGitConfigWrite("git config user.name x")).toBe(false); // repo-local write → ask-gate, not this guard
    expect(isGlobalGitConfigWrite("git config --local core.hooksPath .githooks")).toBe(false);
  });
});

describe("isGhAuthMutation", () => {
  test("blocks state-changing subcommands", () => {
    for (const sub of ["refresh", "login", "logout", "setup-git", "token"]) {
      expect(isGhAuthMutation(`gh auth ${sub}`)).toBe(true);
    }
    expect(isGhAuthMutation("gh auth refresh -h github.com -s workflow")).toBe(true);
  });

  test("allows read-only status", () => {
    expect(isGhAuthMutation("gh auth status")).toBe(false);
    expect(isGhAuthMutation("gh pr list")).toBe(false);
  });
});

describe("isSshAddUnlock", () => {
  test("blocks unlocking", () => {
    expect(isSshAddUnlock("ssh-add ~/.ssh/github_id_ed")).toBe(true);
    expect(isSshAddUnlock("ssh-add")).toBe(true); // bare = loads default keys
    expect(isSshAddUnlock("ssh-add -t 1h ~/.ssh/id_ed25519")).toBe(true);
  });

  test("allows read-only forms", () => {
    expect(isSshAddUnlock("ssh-add -l")).toBe(false);
    expect(isSshAddUnlock("ssh-add -L")).toBe(false);
    expect(isSshAddUnlock("ssh-add -e /usr/lib/ssh/gnome-keyring.so")).toBe(false);
    expect(isSshAddUnlock("ssh-add -h")).toBe(false);
  });
});

describe("credentialMutationReason", () => {
  test("returns vector-specific reasons", () => {
    expect(
      credentialMutationReason(
        "git config --global --remove-section credential.https://github.com",
      ),
    ).toBe(GIT_GLOBAL_CONFIG_REASON);
    expect(credentialMutationReason("gh auth refresh")).toBe(GH_AUTH_MUTATION_REASON);
    expect(credentialMutationReason("ssh-add ~/.ssh/github_id_ed")).toBe(SSH_ADD_UNLOCK_REASON);
  });

  test("benign commands pass untouched", () => {
    expect(credentialMutationReason("gh auth status")).toBeUndefined();
    expect(credentialMutationReason("ssh-add -l")).toBeUndefined();
    expect(credentialMutationReason("git config --get user.name")).toBeUndefined();
    expect(credentialMutationReason("git status")).toBeUndefined();
  });

  test("case-insensitive: uppercase/wrapper forms blocked", () => {
    expect(credentialMutationReason("GH AUTH REFRESH")).toBe(GH_AUTH_MUTATION_REASON);
    expect(credentialMutationReason("SSH-ADD ~/.ssh/id_ed25519")).toBe(SSH_ADD_UNLOCK_REASON);
  });

  test("chain / wrapper / evasion reaches are covered (full command scan)", () => {
    expect(
      credentialMutationReason("cd /repo && git config --global credential.helper store"),
    ).toBe(GIT_GLOBAL_CONFIG_REASON);
    expect(credentialMutationReason('bash -c "gh auth refresh -h github.com"')).toBe(
      GH_AUTH_MUTATION_REASON,
    );
    expect(credentialMutationReason("command ssh-add ~/.ssh/github_id_ed")).toBe(
      SSH_ADD_UNLOCK_REASON,
    );
    expect(credentialMutationReason("set -e; gh auth login --web")).toBe(GH_AUTH_MUTATION_REASON);
    // read-only forms stay allowed on chain reaches too
    expect(credentialMutationReason("cd /repo && ssh-add -l")).toBeUndefined();
    expect(credentialMutationReason("cd /repo && gh auth status")).toBeUndefined();
    expect(
      credentialMutationReason("cd /repo && git config --global --get user.name"),
    ).toBeUndefined();
  });
});
