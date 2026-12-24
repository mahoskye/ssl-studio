#!/usr/bin/env bash
# Runs the type check, every test, the desktop self-tests and a release build on a Mac of GitHub's, with the working
# tree as it is: nothing is committed on your branch. See README.md beside this file.
#
#   tools/macos/check.sh [owner/repository]
set -euo pipefail
cd "$(dirname "$0")/../.."
repo="${1:-${SSL_STUDIO_MAC_REPO:-$(gh repo view --json nameWithOwner -q .nameWithOwner)}}"
seen="$(gh repo view "$repo" --json visibility -q .visibility)"

# One commit of what is here, with no history and nobody's name on it, made beside the branch and its index.
index="$(mktemp)"; trap 'rm -f "$index"' EXIT
cp "$(git rev-parse --git-path index)" "$index"
GIT_INDEX_FILE="$index" git add -A
tree="$(GIT_INDEX_FILE="$index" git write-tree)"
commit="$(GIT_AUTHOR_NAME="Mac check" GIT_AUTHOR_EMAIL="mac-check@localhost" GIT_COMMITTER_NAME="Mac check" GIT_COMMITTER_EMAIL="mac-check@localhost" git commit-tree "$tree" -m "Mac check of a working tree")"
branch="mac-check/$(git rev-parse --short "$tree")"

echo "$(git diff --name-only HEAD "$commit" | wc -l | tr -d ' ') files here differ from your last commit. They go to $repo, which is $seen."
[ "$seen" = "PUBLIC" ] && echo "Anyone can read them there, and may still find them by their number once the branch is gone."
if [ "${SSL_STUDIO_MAC_YES:-}" != "1" ]; then
	read -r -p "Send them? Type yes: " answer
	[ "$answer" = "yes" ] || { echo "Nothing was sent."; exit 1; }
fi

export GIT_TERMINAL_PROMPT=0
push() { git -c credential.helper= -c credential.helper='!gh auth git-credential' push --quiet "https://github.com/$repo.git" "$@"; }
push "$commit:refs/heads/$branch"
trap 'rm -f "$index"; push ":refs/heads/$branch" || echo "The branch $branch is still in $repo: delete it there."' EXIT
for _ in $(seq 30); do
	run="$(gh run list --repo "$repo" --branch "$branch" --commit "$commit" --json databaseId -q '.[0].databaseId')"
	[ -n "$run" ] && break
	sleep 2
done
[ -n "${run:-}" ] || { echo "GitHub started no run for $branch."; exit 1; }
echo "https://github.com/$repo/actions/runs/$run"
result=0
gh run watch "$run" --repo "$repo" --exit-status --interval 15 > /dev/null || result=$?
log="${TMPDIR:-/tmp}/ssl-studio-mac-$run.log"
gh run view "$run" --repo "$repo" --log > "$log"
grep -E "\(fail\)|left out|Left out|selftest report: |selftest: (ok|FAILED)|error TS" "$log" | grep -v '\[36;1m' | cut -f2- | sed -E 's/[0-9T:.-]+Z //' | cut -c1-4000 | sort -u || true
[ "$result" = 0 ] && echo "On macOS: all passed." || echo "On macOS: something failed."
echo "The whole log: $log"
exit "$result"
