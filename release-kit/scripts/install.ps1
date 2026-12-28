<#
.SYNOPSIS
Install an app for the current user on Windows, without administrator rights (release-kit of appkit).

.DESCRIPTION
Downloads the Windows build of the app from its GitHub release (or takes one you downloaded
yourself, -File), checks it against the SHA256SUMS of that release, and installs it in the way the
app is built:

  hub    a program with its own `install` command (a .zip with the program, or the bare program):
         runs `<program> install`, which copies it to its fixed place. A build can have a second
         file, the companion (a window for the hub): it is put beside the program before
         `install` runs, and the program decides what becomes of it
  nsis   an NSIS setup: starts it, and its wizard asks as usual
  inno   an Inno Setup: starts it for the current user (/CURRENTUSER), and its wizard asks as usual

A person installs without this script: the setup and SHA256SUMS downloaded in the browser, the
checksum checked with Get-FileHash, the setup started with a double click (release-kit README, "How
a person installs"). This script is for a build machine, and for a copy of it you keep.

A file this script downloads is marked as coming from the internet (Mark-of-the-Web, as a browser
marks it), so SmartScreen and the signature check of Windows see the setup as they see one from the
browser. Before anything runs, the file must be the one the release lists in SHA256SUMS: nothing runs
when it does not match. (That proves the file is whole and the one of the release, not who made the
release.)

The copy attached to a release is stamped by the release workflow: it knows its repository, its app
and its channel (the release it came with, or the rolling build `latest`) and runs without
parameters. Run it in your own PowerShell, not elevated: the apps install for one user, and an
elevated session belongs to the administrator account, whose profile would get the app.

Parameters (all optional):

  -Version TAG        a release to install instead of the channel of this copy
  -Rolling            the rolling build of main (the pre-release `latest`) instead
  -File PATH          a build you already have: nothing is downloaded; the checksum then comes from
                      -Sums, -Sha256 or a SHA256SUMS file next to it
  -Sums PATH          a SHA256SUMS file ("<hash>  <file>" per line)
  -Sha256 HEX         the expected SHA-256 of the file
  -InstallArgs A,B    more arguments for the install step (`<program> install ...` or the setup)
  -Silent             run an NSIS or Inno setup without its wizard (/S, or /VERYSILENT
                      /SUPPRESSMSGBOXES /CURRENTUSER /NORESTART), for a build machine; INSTALL_SILENT=1
                      in the environment does the same, and so does a GitHub Actions job
                      (GITHUB_ACTIONS=true), where nobody could answer a wizard
  -AllowElevated      install although the session is elevated (a build machine); where no parameter
                      can be passed, INSTALL_ALLOW_ELEVATED=1 in the environment does the same
  -RequireAttestation stop unless the GitHub CLI `gh` confirms the file's attestation (without it a
                      missing `gh`, or a `gh` that cannot ask, is only noted; a file whose
                      attestation does not verify is never installed, nor, by the copy of a release
                      that is attested, a file GitHub has no attestation for)
  -Repo, -App, -Kind, -Program, -ReleaseAsset, -RollingAsset
                      what the release workflow stamps into this copy; given here, they win (for a
                      copy that is not stamped). -ReleaseAsset may hold {version} (the tag without
                      its v) and {triple} (x86_64-pc-windows-msvc).
  -ReleaseCompanion, -RollingCompanion
                      the companion of a hub (stamped as well; the same words in braces). It is checked
                      like the program, and nothing runs when one of the two does not match. A release
                      that does not list it is installed without it.
  -ApiUrl URL         the GitHub API (default https://api.github.com); only https, or a local address
                      (the tests of release-kit run it against a server of their own). A token in
                      GH_TOKEN is sent to this address and nowhere else.

.EXAMPLE
& .\install.ps1 -File "$HOME\Downloads\demo-setup.exe"

.EXAMPLE
& .\install.ps1 -Silent -InstallArgs '--autostart'
#>

# Everything runs in a script block of its own, which takes the parameters: also when the text is run
# by Invoke-Expression (older CI jobs of the apps do), the script sets no variable, strict mode or
# preference of the session that runs it. `@args` hands named parameters and switches on as they were given.
& {
    param(
        [string] $Version = '',
        [switch] $Rolling,
        [string] $File = '',
        [string] $Sums = '',
        [string] $Sha256 = '',
        [string[]] $InstallArgs = @(),
        [switch] $Silent,
        [switch] $AllowElevated,
        [switch] $RequireAttestation,
        [string] $Repo = '',
        [string] $App = '',
        [string] $Kind = '',
        [string] $Program = '',
        [string] $ReleaseAsset = '',
        [string] $RollingAsset = '',
        [string] $ReleaseCompanion = '',
        [string] $RollingCompanion = '',
        [string] $ApiUrl = 'https://api.github.com'
    )
    Set-StrictMode -Version Latest
    $ErrorActionPreference = 'Stop'
    $ProgressPreference = 'SilentlyContinue'

    # release-kit:stamp:begin (filled by the publish action of release-kit; empty in the source)
    $StampRepo = ''
    $StampChannel = ''
    $StampApp = ''
    $StampKind = ''
    $StampProgram = ''
    $StampReleaseAsset = ''
    $StampRollingAsset = ''
    $StampReleaseCompanion = ''
    $StampRollingCompanion = ''
    $StampAttested = ''
    # release-kit:stamp:end

    # A plain word: it goes into a URL, a file name and a command line. `\z`, not `$`: `$` also
    # matches before a final line break.
    $plain = '^[A-Za-z0-9._-]+\z'

    function Exit-Install([string] $Message) {
        throw "install.ps1: $Message"
    }

    function Select-Given([string] $Given, [string] $Stamped) {
        if ($Given -ne '') { return $Given }
        return $Stamped
    }

    # A private repository answers an anonymous download with 404. With a token in GH_TOKEN (or
    # GITHUB_TOKEN; read access to the repository is enough) a file comes through the API instead:
    # the asset is looked up by name and fetched from its API address, and the token is not sent on
    # to the storage host the API redirects to.
    $token = ''
    if ($env:GH_TOKEN) { $token = $env:GH_TOKEN } elseif ($env:GITHUB_TOKEN) { $token = $env:GITHUB_TOKEN }
    # The token goes to this address: https, or a loopback address (tests), never plain http to another host.
    $ApiUrl = $ApiUrl.TrimEnd('/')
    if ($ApiUrl -cnotmatch '^(https://|http://(127\.0\.0\.1|localhost)(:[0-9]+)?(/|\z))') {
        Exit-Install "-ApiUrl must be an https address (or a local one): $ApiUrl"
    }
    $apiHeaders = @{ 'User-Agent' = 'release-kit-install' }
    if ($token -ne '') { $apiHeaders['Authorization'] = "Bearer $token" }

    # One request to the address of an asset at the API, without following a redirect: the API answers 302 to
    # the storage host, and the token must not go along. No cmdlet does this the same way in both PowerShells
    # (`-MaximumRedirection 0` throws in Windows PowerShell 5.1 without handing over the response), so
    # HttpWebRequest, which both have. Returns the address to go to, or '' when the file itself came in this
    # answer (written to $OutFile).
    function Get-AssetRedirect([string] $Url, [hashtable] $Headers, [string] $OutFile) {
        $request = [System.Net.HttpWebRequest]::Create($Url)
        $request.AllowAutoRedirect = $false
        $request.Method = 'GET'
        $request.UserAgent = $Headers['User-Agent']
        $request.Accept = $Headers['Accept']
        $request.Headers['Authorization'] = $Headers['Authorization']
        try { $response = $request.GetResponse() }
        catch [System.Net.WebException] {
            $response = $_.Exception.Response
            if (-not $response) { throw }
        }
        try {
            $code = [int] $response.StatusCode
            if ($code -ge 300 -and $code -lt 400) {
                $location = [string] $response.Headers['Location']
                if ($location -eq '') { throw "the answer of $Url is a redirect without a Location" }
                # a relative Location is relative to the address that answered
                return (New-Object System.Uri (New-Object System.Uri $Url), $location).AbsoluteUri
            }
            if ($code -lt 200 -or $code -ge 300) { throw "the answer of $Url is $code" }
            $stream = $response.GetResponseStream()
            try {
                $file = [System.IO.File]::Create($OutFile)
                try { $stream.CopyTo($file) } finally { $file.Dispose() }
            }
            finally { $stream.Dispose() }
            return ''
        }
        finally { $response.Dispose() }
    }

    function Get-ReleaseFile([string] $From, [string] $Channel, [string] $Name, [string] $OutFile) {
        if ($token -eq '') {
            Invoke-WebRequest -Uri "https://github.com/$From/releases/download/$Channel/$Name" -OutFile $OutFile -UseBasicParsing
            return
        }
        $release = Invoke-RestMethod -Uri "$ApiUrl/repos/$From/releases/tags/$Channel" -Headers $apiHeaders -UseBasicParsing
        $asset = @($release.assets | Where-Object { $_.name -ceq $Name }) | Select-Object -First 1
        if (-not $asset) { throw "the release $Channel of $From has no file $Name" }
        $headers = @{} + $apiHeaders
        $headers['Accept'] = 'application/octet-stream'
        $location = Get-AssetRedirect -Url $asset.url -Headers $headers -OutFile $OutFile
        if ($location -eq '') { return }
        Invoke-WebRequest -Uri $location -OutFile $OutFile -UseBasicParsing
    }

    # The name of a build in a channel; '' when the channel has none.
    function Get-BuildName([string] $Channel, [string] $OfRelease, [string] $OfRolling) {
        if ($Channel -cin @('latest', 'nightly', 'stable')) {
            return $OfRolling.Replace('{triple}', 'x86_64-pc-windows-msvc')
        }
        return $OfRelease.Replace('{version}', ($Channel -replace '^v', '')).Replace('{triple}', 'x86_64-pc-windows-msvc')
    }

    # Marked as a browser marks a download (Mark-of-the-Web, zone 3 = internet): SmartScreen and the signature
    # check of Windows then see the setup as one from the browser, and a signed setup shows its publisher. A
    # file system without alternate streams (FAT) cannot hold the mark: said, not a stop.
    function Write-WebMark([string] $Path, [string] $Url) {
        try {
            Set-Content -LiteralPath $Path -Stream 'Zone.Identifier' -Encoding Ascii -Value @(
                '[ZoneTransfer]', 'ZoneId=3', "HostUrl=$Url")
        }
        catch { Write-Output "the download could not be marked as coming from the internet: $($_.Exception.Message)" }
    }

    # The checksum a SHA256SUMS file lists for a file; '' when it does not list it.
    function Get-ListedSum([string] $List, [string] $Leaf) {
        foreach ($line in Get-Content -LiteralPath $List) {
            # Lines are "<hash>  <file>" (or "<hash> *<file>"); the file name must match whole.
            if ($line -match '^([0-9A-Fa-f]{64})\s+\*?(.+)\z' -and $Matches[2] -ceq $Leaf) { return $Matches[1] }
        }
        return ''
    }

    function Assert-Sum([string] $Path, [string] $Expected) {
        $actual = (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($actual -ne $Expected.ToLowerInvariant()) {
            Exit-Install "the checksum of $Path does not match (expected $($Expected.ToLowerInvariant()), got $actual): nothing was installed"
        }
    }

    $repo = Select-Given $Repo $StampRepo
    $app = Select-Given $App $StampApp
    $kind = Select-Given $Kind $StampKind
    $program = Select-Given $Program $StampProgram
    $releaseAsset = Select-Given $ReleaseAsset $StampReleaseAsset
    $rollingAsset = Select-Given $RollingAsset $StampRollingAsset
    $releaseCompanion = Select-Given $ReleaseCompanion $StampReleaseCompanion
    $rollingCompanion = Select-Given $RollingCompanion $StampRollingCompanion

    if ($app -eq '') { $app = 'app' }
    if ($app -cnotmatch $plain) { Exit-Install "-App must be a plain word: $app" }
    if (@('hub', 'nsis', 'inno') -cnotcontains $kind) {
        Exit-Install "-Kind must be hub, nsis or inno (this copy is not stamped: give -Kind and the rest)"
    }
    if ($kind -eq 'hub' -and $program -cnotmatch $plain) {
        Exit-Install '-Program must be the file name of the program'
    }
    if ($kind -ne 'hub' -and ($releaseCompanion -ne '' -or $rollingCompanion -ne '')) {
        Exit-Install "a companion is for -Kind hub only (a setup brings its files itself)"
    }

    # The app belongs to one user: elevated, it would be the administrator account. A build machine says it means
    # it with -AllowElevated, or with INSTALL_ALLOW_ELEVATED=1 where no parameter can be passed (the published jobs
    # of the apps run the text of the script through Invoke-Expression on an elevated VM).
    $allowElevated = $AllowElevated -or $env:INSTALL_ALLOW_ELEVATED -ceq '1'
    $principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
    if (-not $allowElevated -and $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
        Exit-Install 'do not run this elevated: it installs for one user, without administrator rights (-AllowElevated for a build machine)'
    }

    # A Claude session runs inside the Claude app, a packaged app: what it writes below AppData and into the registry
    # stays in the app's private store, and the login entry, the links and every terminal outside it keep starting
    # the old program. So nothing is installed from there, whatever kind the app is.
    if ($env:CLAUDECODE) {
        Exit-Install 'install in a normal terminal, not in a Claude session (the Claude app keeps what is written below AppData in its private store): run the same command in a terminal of your own'
    }

    $work = Join-Path ([IO.Path]::GetTempPath()) ("$app-install-" + [Guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $work | Out-Null
    $channel = ''
    $companion = ''
    try {
        if ($File -eq '') {
            if ($repo -cnotmatch '^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+\z') {
                Exit-Install '-Repo must be OWNER/NAME (this copy is not stamped)'
            }
            if ($env:PROCESSOR_ARCHITECTURE -ne 'AMD64') {
                Exit-Install "no build for Windows on $env:PROCESSOR_ARCHITECTURE"
            }
            # Windows PowerShell 5.1 may offer a fixed set without TLS 1.2: it is added, nothing taken
            # away. SystemDefault (0, what pwsh has) lets the system choose, TLS 1.3 included: left alone.
            $offered = [Net.ServicePointManager]::SecurityProtocol
            if ([int] $offered -ne 0 -and -not ($offered -band [Net.SecurityProtocolType]::Tls12)) {
                [Net.ServicePointManager]::SecurityProtocol = $offered -bor [Net.SecurityProtocolType]::Tls12
            }

            # The channel: what was asked, else what this copy was stamped with, else the newest
            # published release (and the rolling build when there is none yet).
            $channel = $StampChannel
            if ($Version -ne '') { $channel = $Version }
            elseif ($Rolling) { $channel = 'latest' }
            if ($channel -eq '') {
                Write-Output "looking for the newest release of $repo"
                try {
                    $newest = Invoke-RestMethod -Uri "$ApiUrl/repos/$repo/releases/latest" -Headers $apiHeaders -UseBasicParsing
                    $channel = [string] $newest.tag_name
                }
                catch {
                    # Only "there is none" (404) means the rolling build; no network or a rate limit
                    # stops instead of quietly installing something else.
                    $response = $_.Exception.PSObject.Properties['Response']
                    if ($response -and $response.Value -and [int] $response.Value.StatusCode -eq 404) {
                        Write-Output 'no published release yet: taking the rolling build of main'
                        $channel = 'latest'
                    }
                    else { throw }
                }
            }
            if ($channel -cnotmatch $plain) {
                Exit-Install "the version has a character that is not allowed: $channel"
            }
            $name = Get-BuildName -Channel $channel -OfRelease $releaseAsset -OfRolling $rollingAsset
            if ($name -eq '') { Exit-Install "the channel $channel has no build for Windows" }
            if ($name -cnotmatch $plain) { Exit-Install "the file name is not a plain word: $name" }

            Write-Output "downloading $name ($channel)"
            $path = Join-Path $work $name
            Get-ReleaseFile -From $repo -Channel $channel -Name $name -OutFile $path
            Write-WebMark -Path $path -Url "https://github.com/$repo/releases/download/$channel/$name"
            try {
                Get-ReleaseFile -From $repo -Channel $channel -Name 'SHA256SUMS' -OutFile (Join-Path $work 'SHA256SUMS')
            }
            catch {
                if ($channel -cin @('latest', 'nightly', 'stable')) {
                    # It cannot be told from here whether a build is being published or the last one stopped half way.
                    Exit-Install 'SHA256SUMS of the rolling build is missing: either a build is being published right now (try again in a few minutes), or its last publish failed and the next green build of the app brings them back'
                }
                throw
            }
            $Sums = Join-Path $work 'SHA256SUMS'

            # The companion: only a release that lists it has it (one from before it is installed as it was then).
            $second = Get-BuildName -Channel $channel -OfRelease $releaseCompanion -OfRolling $rollingCompanion
            if ($second -ne '') {
                if ($second -cnotmatch $plain) { Exit-Install "the file name is not a plain word: $second" }
                if ($second -ieq $name) { Exit-Install "the companion is the program itself: $second" }
                if ((Get-ListedSum -List $Sums -Leaf $second) -eq '') {
                    Write-Output "$channel has no ${second}: installing without it"
                }
                else {
                    Write-Output "downloading $second ($channel)"
                    $companion = Join-Path $work $second
                    Get-ReleaseFile -From $repo -Channel $channel -Name $second -OutFile $companion
                    Write-WebMark -Path $companion -Url "https://github.com/$repo/releases/download/$channel/$second"
                }
            }
        }
        else {
            if (-not (Test-Path -LiteralPath $File -PathType Leaf)) { Exit-Install "no such file: $File" }
            # The full path: a bare name would be checked here but run from the PATH (an old install).
            $path = (Resolve-Path -LiteralPath $File).ProviderPath
        }

        # The checksum: never skipped. A file you have already needs one of the three sources.
        $expected = $Sha256
        if ($expected -eq '') {
            if ($Sums -eq '') {
                $beside = Join-Path (Split-Path -Parent $path) 'SHA256SUMS'
                if (Test-Path -LiteralPath $beside -PathType Leaf) { $Sums = $beside }
            }
            if ($Sums -eq '') { Exit-Install "no checksum for ${path}: give -Sums FILE or -Sha256 HEX" }
            if (-not (Test-Path -LiteralPath $Sums -PathType Leaf)) { Exit-Install "no such file: $Sums" }
            $leaf = Split-Path -Leaf $path
            $expected = Get-ListedSum -List $Sums -Leaf $leaf
            if ($expected -eq '') { Exit-Install "$leaf is not listed in $Sums" }
        }
        Assert-Sum -Path $path -Expected $expected
        # Both, before one of them is used. (-Sha256 with a download names the program; the companion is in SHA256SUMS.)
        if ($companion -ne '') {
            Assert-Sum -Path $companion -Expected (Get-ListedSum -List $Sums -Leaf (Split-Path -Leaf $companion))
        }
        Write-Output 'checksum ok'

        # The attestation (release-kit README, "Attestation"), checked by the GitHub CLI when it is there. It is the
        # stronger check, but only when this script did not come from the same release as the file: then a swapped
        # release brings a swapped script as well.
        if ($channel -eq '') {
            if ($Version -ne '') { $channel = $Version }
            elseif ($Rolling) { $channel = 'latest' }
            else { $channel = $StampChannel }
        }
        $ghName = 'gh'
        if ($env:INSTALL_GH) { $ghName = $env:INSTALL_GH }
        $gh = Get-Command -Name $ghName -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
        # Every file on its own: a swapped companion beside a good program is caught as well.
        foreach ($built in @(@($path, $companion) | Where-Object { $_ -ne '' })) {
            $skip = ''
            if ($repo -cnotmatch '^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+\z') { $skip = 'no repository is known (-Repo)' }
            elseif (-not $gh) { $skip = 'the GitHub CLI (gh) is not installed' }
            else {
                $verify = @('attestation', 'verify', $built, '-R', $repo)
                if ($channel -cin @('latest', 'nightly', 'stable')) { $verify += @('--signer-workflow', "$repo/.github/workflows/rolling.yml") }
                elseif ($channel -ne '') { $verify += @('--signer-workflow', "$repo/.github/workflows/release.yml") }
                # Windows PowerShell 5.1 turns a line on stderr of a program into an error under 'Stop'; gh writes its
                # verdict there, so for this one call errors are text.
                $before = $ErrorActionPreference
                $ErrorActionPreference = 'Continue'
                # "$_" per line: Out-String of a stderr line would prefix it with the program's name in 5.1.
                try { $said = (@(& $gh.Source @verify 2>&1 | ForEach-Object { "$_" }) -join "`n"); $rc = $LASTEXITCODE }
                finally { $ErrorActionPreference = $before }
                # gh's status is in $rc now. Left in $LASTEXITCODE it would outlive this script: a caller that reads it
                # afterwards (the powershell shell of GitHub Actions ends every step with `exit $LASTEXITCODE`) would
                # see a failure where the check was only noted and the install went on.
                $global:LASTEXITCODE = 0
                if ($rc -eq 0) { Write-Output "attestation ok ($repo)" }
                # A release this copy knows to be attested: a file GitHub has no attestation for was not built by it.
                elseif ($StampAttested -ne '' -and $said -match "(?is)no attestations found|HTTP 404.*/attestations/") {
                    Write-Output $said.TrimEnd()
                    Exit-Install "GitHub has no attestation for ${built}: nothing was installed (a release from before attestations: use the install script attached to it)"
                }
                # Else only gh's verdict that the attestation is wrong stops the install. Anything else - no attestation (a
                # build from before them), not signed in, no network - means it could not be checked, which is not a "no".
                elseif ($said -match "(?i)verification failed|mismatch|does not match|doesn't match") {
                    Write-Output $said.TrimEnd()
                    Exit-Install "the attestation of $built does not verify: nothing was installed"
                }
                else {
                    $first = @($said -split '\r?\n' | Where-Object { $_.Trim() -ne '' })
                    $line = ''
                    if ($first.Count -gt 0) { $line = $first[0].Trim() }
                    $skip = "gh could not check it ($line)"
                }
            }
            if ($skip -ne '') {
                if ($RequireAttestation) { Exit-Install "${skip}, and -RequireAttestation was given: nothing was installed" }
                Write-Output "attestation not checked: $skip"
            }
        }

        if ($kind -eq 'hub') {
            $exe = $path
            if ($path -like '*.zip') {
                # Every entry must land inside the folder it is unpacked into; checked before anything
                # is written. ExtractToDirectory refuses such a path as well, and throws on any error
                # (Expand-Archive only reports one and goes on).
                $unpacked = Join-Path $work 'unpacked'
                $root = [IO.Path]::GetFullPath($unpacked) + [IO.Path]::DirectorySeparatorChar
                Add-Type -AssemblyName System.IO.Compression.FileSystem
                $zip = [IO.Compression.ZipFile]::OpenRead($path)
                try {
                    foreach ($entry in $zip.Entries) {
                        $target = [IO.Path]::GetFullPath([IO.Path]::Combine($root, $entry.FullName))
                        if (-not $target.StartsWith($root, [StringComparison]::OrdinalIgnoreCase)) {
                            Exit-Install "the archive holds a path that leaves its folder ($($entry.FullName)): nothing was installed"
                        }
                    }
                }
                finally {
                    $zip.Dispose()
                }
                [IO.Compression.ZipFile]::ExtractToDirectory($path, $unpacked)
                $exe = Join-Path $unpacked $program
                if (-not (Test-Path -LiteralPath $exe -PathType Leaf)) { Exit-Install "the archive holds no $program" }
            }
            # `install` of the program takes the companion from its own folder: a bare program lies beside it in the
            # work folder already, an unpacked one gets it there.
            if ($companion -ne '') {
                $beside = Join-Path (Split-Path -Parent $exe) (Split-Path -Leaf $companion)
                if ($beside -ne $companion) {
                    if (Test-Path -LiteralPath $beside) { Exit-Install "the archive holds $(Split-Path -Leaf $companion) as well: nothing was installed" }
                    Copy-Item -LiteralPath $companion -Destination $beside
                }
            }
            # Every call of the program is piped: a hub is a window program (appkit docs/PROCESSES.md), and a
            # shell waits for one only then. `$x = (& $exe ...)` alone closes the pipe while it still runs and
            # leaves $LASTEXITCODE unset.
            $newVersion = (& $exe --version | Out-String).Trim()
            if ($LASTEXITCODE -ne 0) { Exit-Install 'the program does not run' }
            Write-Output "installing $newVersion"
            # `install` copies the program to its fixed place; its exit status is ours.
            & $exe install @InstallArgs | Out-Host
            if ($LASTEXITCODE -ne 0) { Exit-Install "$program install failed (see above)" }
            Write-Output "installed $newVersion"
        }
        else {
            # A person sees the wizard of the setup (and SmartScreen, for a file with the mark); without a wizard only
            # where nobody could answer one: -Silent, INSTALL_SILENT=1, or a GitHub Actions job.
            $quiet = $Silent -or $env:INSTALL_SILENT -ceq '1' -or $env:GITHUB_ACTIONS -ceq 'true'
            if ($kind -eq 'nsis') {
                if ($quiet) { $flags = @('/S') } else { $flags = @() }
            }
            elseif ($quiet) {
                $flags = @('/VERYSILENT', '/SUPPRESSMSGBOXES', '/CURRENTUSER', '/NORESTART')
            }
            else {
                $flags = @('/CURRENTUSER')
            }
            # Start-Process joins the arguments with spaces: one with a space in it is quoted here.
            foreach ($arg in $InstallArgs) {
                if ($arg -match '\s') { $flags += '"' + $arg + '"' } else { $flags += $arg }
            }
            if ($quiet) {
                Write-Output "running the setup silently ($($flags -join ' '))"
                # -NoNewWindow: a console program here (a wrapper script) shares this console instead of opening a
                # window of its own that takes the focus; the usual GUI setup has no console either way.
                $proc = Start-Process -FilePath $path -ArgumentList $flags -Wait -PassThru -NoNewWindow
            }
            else {
                $shown = ''
                if ($flags.Count -gt 0) { $shown = " ($($flags -join ' '))" }
                Write-Output "starting the setup${shown}: answer its wizard"
                # Started as the shell starts a double-clicked file, so Windows checks the mark and the signature
                # first. Start-Process refuses an empty -ArgumentList.
                $start = @{ FilePath = $path; Wait = $true; PassThru = $true }
                if ($flags.Count -gt 0) { $start['ArgumentList'] = $flags }
                # Turned down at SmartScreen or at the question for administrator rights, the start fails as a whole:
                # said as such, not as the bare error of Start-Process.
                try { $proc = Start-Process @start }
                catch { Exit-Install "the setup did not start ($($_.Exception.Message)): nothing was installed" }
            }
            if ($proc.ExitCode -ne 0) {
                # The usual cause: the app still runs and locks the files the setup replaces. A silent Inno Setup
                # answers its Abort/Retry/Ignore box itself with Abort (exit code 5), and the bare code says
                # nothing. Named here, not refused up front: a build of the same name running from elsewhere
                # (a checkout) locks nothing of the installed copy.
                $exeName = $program
                if ($exeName -eq '') { $exeName = "$app.exe" }
                $running = @(Get-Process -Name ([IO.Path]::GetFileNameWithoutExtension($exeName)) -ErrorAction SilentlyContinue)
                $hint = ''
                if ($running.Count -gt 0) {
                    $where = ($running | ForEach-Object {
                            $at = $_.Path
                            if (-not $at) { $at = 'path not readable' }
                            "pid $($_.Id), $at"
                        }) -join '; '
                    $hint = ": $exeName is running ($where) and may lock the files the setup replaces. Stop it (and whatever starts it again, such as a hub) and run this again"
                }
                elseif ($kind -eq 'inno' -and $proc.ExitCode -eq 5) {
                    $hint = ': the setup aborted, most often because a file it replaces is in use (the app or a part of it still running)'
                }
                Exit-Install "the setup failed with exit code $($proc.ExitCode)$hint"
            }
            Write-Output "installed $app"
        }
    }
    finally {
        Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
    }
} @args
