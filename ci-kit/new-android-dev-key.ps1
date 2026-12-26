<#
.SYNOPSIS
Make the development key with which GitHub signs the Android packages, and hand it to the repositories. Run once, by
the maintainer, in a terminal of their own.

.DESCRIPTION
A NEW key, only for the development builds GitHub signs: never the key of a release, and not the development key of a
machine that exists already. Per repository it creates the environment `android-dev` (branch main only), stores the
keystore and its password as secrets of that environment, and the SHA-256 of the certificate as its variable.

Nothing secret is printed. The password is typed by the maintainer (twice) and belongs in the password manager; the
keystore file needs a second copy offline. Only the fingerprint of the certificate is written to a file for the
repository.

It refuses inside a Claude session and on a workstation. Environments of a private repository need a paid GitHub plan:
such a repository is named and skipped.

.PARAMETER Repo
The repositories that get the key.

.PARAMETER KeyDir
Where the keystore file is written. Never inside a repository.

.PARAMETER UseExisting
The keystore in KeyDir is there already (a further repository later): no new key.

.EXAMPLE
pwsh ci-kit/new-android-dev-key.ps1 -WhatIf    # say what would happen, change nothing
pwsh ci-kit/new-android-dev-key.ps1
#>
[CmdletBinding(SupportsShouldProcess, ConfirmImpact = 'High')]
param(
  [string[]]$Repo = @('WKDSteve/testing-desktop', 'WKDSteve/tasks-desktop'),
  [string]$KeyDir = (Join-Path $env:USERPROFILE '.android-keys\ci-dev'),
  [string]$Alias = 'android-dev-ci',
  [string]$FingerprintFile = 'android-dev.cert.sha256',
  [switch]$UseExisting
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Stop-Here([string]$Message) {
  [Console]::Error.WriteLine("new-android-dev-key: $Message")
  exit 2
}
function Say([string]$Message) { [Console]::Out.WriteLine("new-android-dev-key: $Message") }
function Invoke-Gh {
  # $input is passed on to gh: a secret goes through stdin, never through the command line.
  $value = @($input)
  if ($value.Count) { $value[0] | & gh @args | Out-Null } else { & gh @args | Out-Null }
  if ($LASTEXITCODE -ne 0) { Stop-Here "'gh $($args[0]) $($args[1])' failed with exit code $LASTEXITCODE" }
}

if ($env:CLAUDECODE) {
  Stop-Here 'this is a Claude session: the key is made by the maintainer, in a terminal of their own'
}
if ("$env:NVIM_MACHINE_ROLE".Trim().ToLowerInvariant() -eq 'workstation') { Stop-Here 'not on the workstation' }
$keytool = if ($env:JAVA_HOME) { Join-Path $env:JAVA_HOME 'bin\keytool.exe' } else { (Get-Command keytool -ErrorAction SilentlyContinue)?.Source }
if (-not $keytool -or -not (Test-Path -LiteralPath $keytool)) { Stop-Here 'keytool not found: set JAVA_HOME' }
if (-not (Get-Command gh -ErrorAction SilentlyContinue)) { Stop-Here 'gh not found' }

$keystore = Join-Path $KeyDir 'android-dev-ci.p12'
$full = [IO.Path]::GetFullPath($keystore)
for ($dir = Split-Path $full; $dir; $dir = Split-Path $dir) {
  if (Test-Path -LiteralPath (Join-Path $dir '.git')) { Stop-Here "the keystore would lie inside a repository ($dir)" }
}
if ($UseExisting -and -not (Test-Path -LiteralPath $keystore)) { Stop-Here "no keystore at $keystore" }
if (-not $UseExisting -and (Test-Path -LiteralPath $keystore)) {
  Stop-Here "$keystore is there already: -UseExisting takes it, a new key needs it moved away first"
}

$targets = foreach ($name in $Repo) {
  $visibility = gh api "repos/$name" --jq .visibility
  if ($LASTEXITCODE -ne 0) { Stop-Here "$name cannot be read" }
  if ($visibility -ne 'public') {
    Say "$name is $visibility - environments need a paid plan there: skipped"
  } else { $name }
}
if (-not $targets) { Stop-Here 'no repository to give the key to' }

if (-not $PSCmdlet.ShouldProcess("$($targets -join ', ') and $keystore", 'create the key and store it as secrets')) {
  foreach ($name in $targets) {
    Say "would create on ${name}: environment android-dev (branch main), secrets ANDROID_DEV_KEYSTORE_BASE64 and ANDROID_DEV_KEYSTORE_PASSWORD, variable ANDROID_DEV_CERT_SHA256"
  }
  exit 0
}

$first = [Net.NetworkCredential]::new('', (Read-Host 'Password of the keystore (put it into the password manager)' -AsSecureString)).Password
if (-not $UseExisting) {
  $again = [Net.NetworkCredential]::new('', (Read-Host 'The same password again' -AsSecureString)).Password
  if ($first -cne $again) { Stop-Here 'the two passwords differ' }
}
if ($first.Length -lt 12) { Stop-Here 'at least 12 characters' }

try {
  # keytool reads the password from a variable of this process only.
  $env:ANDROID_DEV_KEY_PASS = $first
  if (-not $UseExisting) {
    $null = New-Item -ItemType Directory -Force $KeyDir
    & $keytool -genkeypair -keystore $keystore -storetype PKCS12 -alias $Alias -keyalg RSA -keysize 4096 `
      -validity 10950 -dname 'CN=android development build' -storepass:env ANDROID_DEV_KEY_PASS | Out-Null
    if ($LASTEXITCODE -ne 0) { Stop-Here 'keytool could not make the key' }
  }
  $listing = & $keytool -list -v -keystore $keystore -alias $Alias -storepass:env ANDROID_DEV_KEY_PASS
  if ($LASTEXITCODE -ne 0) { Stop-Here 'the keystore cannot be opened (wrong password or alias?)' }
} finally {
  Remove-Item Env:ANDROID_DEV_KEY_PASS -ErrorAction SilentlyContinue
}
$line = $listing | Where-Object { $_ -match 'SHA256:\s*([0-9A-Fa-f:]{95})' } | Select-Object -First 1
if (-not $line) { Stop-Here 'keytool named no SHA-256' }
$fingerprint = ([regex]::Match($line, 'SHA256:\s*([0-9A-Fa-f:]{95})').Groups[1].Value -replace ':', '').ToLowerInvariant()

foreach ($name in $targets) {
  '{"deployment_branch_policy":{"protected_branches":false,"custom_branch_policies":true}}' |
    Invoke-Gh api -X PUT "repos/$name/environments/android-dev" --input -
  $policies = gh api "repos/$name/environments/android-dev/deployment-branch-policies" --jq '.branch_policies[].name'
  if ($LASTEXITCODE -ne 0) { Stop-Here "the branch rules of $name cannot be read" }
  if (@($policies) -notcontains 'main') {
    Invoke-Gh api -X POST "repos/$name/environments/android-dev/deployment-branch-policies" -f name=main -f type=branch
  }
  $others = @($policies | Where-Object { $_ -and $_ -ne 'main' })
  if ($others) { Stop-Here "$name allows further branches for android-dev ($($others -join ', ')): remove them first" }
  [Convert]::ToBase64String([IO.File]::ReadAllBytes($full)) |
    Invoke-Gh secret set ANDROID_DEV_KEYSTORE_BASE64 --env android-dev --repo $name
  $first | Invoke-Gh secret set ANDROID_DEV_KEYSTORE_PASSWORD --env android-dev --repo $name
  Invoke-Gh variable set ANDROID_DEV_CERT_SHA256 --env android-dev --repo $name --body $fingerprint
  Say "$name has the key"
}
$first = $null
[IO.File]::WriteAllText((Join-Path (Get-Location) $FingerprintFile), "$fingerprint`n")
Say "certificate SHA-256 written to $FingerprintFile (public; it may go into the repository)"
Say "NOW: copy $keystore to a second place that is offline, beside the entry in the password manager."
Say 'A lost key means: uninstall the app on the phone and install it again.'
