# Runs SSL Studio's self-test in the desktop session (started by the
# "SSL Studio self-test" task) and keeps its log beside the report.
$repo = Join-Path $HOME "ssl-studio"
$log = Join-Path $HOME "selftest.log"
Set-Location $repo
$env:Path = [Environment]::GetEnvironmentVariable("Path", "User") + ";" + [Environment]::GetEnvironmentVariable("Path", "Machine")
# The last line goes the same way as the rest: added to the file afterwards, it is lost when someone reads the log then.
& { hutch run selftest; "exit $LASTEXITCODE" } *> $log
