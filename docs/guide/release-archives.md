# Hornbook guide: run Hornbook from a release archive

Install **Node.js 22 or newer** and **Git** first. Check them with
`node --version` and `git --version`. Put Node on a trusted absolute
PATH outside your project. The launcher skips relative entries and Node
inside the working directory. You also need tar to unpack the download.

## Verify and unpack

Choose `linux-x64`, `windows-x64` or `darwin-arm64` (Apple silicon).
Get the matching archive and trusted `SHA256SUMS` for the same version.
Before extracting anything, compare the entire SHA-256 digest for that
exact filename. Stop if it is missing or differs. Checksums detect damaged
files but do not authenticate the publisher.

For example, in a fresh directory containing just the Linux download and
checksum list, run the first two commands and check the matching line.
On macOS use `shasum -a 256 hornbook-*-darwin-arm64.tar.gz` instead
and substitute that filename in the tar command.

```sh
sha256sum hornbook-*-linux-x64.tar.gz
cat SHA256SUMS
tar -xzf hornbook-*-linux-x64.tar.gz
launcher="$PWD/package/hb"
cd /path/to/your/project
"$launcher" --version
"$launcher" --help
```

On Windows use PowerShell. Compare the digest ignoring letter case before
running tar.

```powershell
$file = Get-Item .\hornbook-*-windows-x64.tar.gz
(Get-FileHash $file.FullName -Algorithm SHA256).Hash
Get-Content .\SHA256SUMS
tar -xzf $file.Name
$launcher = Resolve-Path .\package\hb.exe
Set-Location -LiteralPath (Read-Host "Project folder")
& $launcher --version
& $launcher --help
```

Keep the entire extracted `package` directory together. The program runs
its adjacent `bin/hb.mjs` with your installed Node from your current project.

## Build locally as a maintainer

Start at the root of a clean, reviewed and sanitized checkout. In addition
to the prerequisites above, install npm and a local Go toolchain (Go 1.22+
with its LICENSE and PATENTS files). Use fresh empty output directories
outside the checkout. For example, on Linux run either command below.

```sh
node scripts/build-release-archive.mjs linux-x64 ../single
node scripts/build-release-archive.mjs all ../all
```

Linux can also build either other target by name. On Windows or macOS
replace `linux-x64` with the native target and use a fresh destination.
The builder packs offline with npm lifecycle scripts disabled and compiles
the standard-library launcher locally. It writes one
`hornbook-<version>-<target>.tar.gz` per target and writes `SHA256SUMS`
last. Discard failed output. On Linux run `sha256sum -c SHA256SUMS` inside
each output directory and require OK for every requested archive before
extracting. Test each on its native system before release. Building does
not publish anything.
