# Checking on macOS

Apple lets macOS run on its own computers only, also in a virtual machine. So
there is no Mac beside the Windows test machine: the checks run on one of
GitHub's, with the build this repository has (`.github/workflows/build.yml`).

    tools/macos/check.sh

sends the working tree as it is, committed or not, and waits. It runs the type
check, every test, the desktop self-tests (not the close check, which needs
Linux or Windows) and a release build, names what failed, and removes its
branch. It needs `gh`, signed in.

**What is sent can be read by whoever can read the repository.** This one is
public. The script says so and asks first. To keep work to yourself, make a
private repository once and name it:

    gh repo create ssl-studio-mac --private --add-readme
    tools/macos/check.sh <you>/ssl-studio-mac

GitHub's Macs cost nothing for a public repository. In a private one their
time counts against the account's allowance, several minutes for each.

On your own Mac none of this is needed: `hutch run check`, `hutch run test`,
`hutch run selftest`.
