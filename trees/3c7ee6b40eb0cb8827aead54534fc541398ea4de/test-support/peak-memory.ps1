# Runs one process to completion and reads its peak working set from outside
# it, for `peak-memory.js` (#328): on Windows a process cannot read its own
# without unsafe code, which cst forbids. The process handle .NET holds from
# the start stays open after the process exits, and Windows keeps a process's
# counters while a handle to it is open, so GetProcessMemoryInfo reads the
# peak once the process has ended.
#
# -Request names a JSON file: command, args, cwd, timeout (milliseconds, -1
# for none), and the files to write the process's stdout and stderr to and
# the result to. The result is JSON: status (null when the timeout ended the
# process) and peakMemory in bytes.
param([Parameter(Mandatory = $true)] [string] $Request)
$ErrorActionPreference = 'Stop'

$asked = Get-Content -LiteralPath $Request -Raw | ConvertFrom-Json

Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;

public static class CausetPeakMemory {
  [StructLayout(LayoutKind.Sequential)]
  private struct Counters {
    public uint cb;
    public uint PageFaultCount;
    public UIntPtr PeakWorkingSetSize;
    public UIntPtr WorkingSetSize;
    public UIntPtr QuotaPeakPagedPoolUsage;
    public UIntPtr QuotaPagedPoolUsage;
    public UIntPtr QuotaPeakNonPagedPoolUsage;
    public UIntPtr QuotaNonPagedPoolUsage;
    public UIntPtr PagefileUsage;
    public UIntPtr PeakPagefileUsage;
  }

  [DllImport("psapi.dll", SetLastError = true)]
  private static extern bool GetProcessMemoryInfo(IntPtr process, out Counters counters, uint size);

  public static ulong Of(IntPtr process) {
    Counters counters;
    uint size = (uint)Marshal.SizeOf(typeof(Counters));
    if (!GetProcessMemoryInfo(process, out counters, size)) {
      throw new Win32Exception(Marshal.GetLastWin32Error());
    }
    return (ulong)counters.PeakWorkingSetSize;
  }
}
'@

$start = [System.Diagnostics.ProcessStartInfo]::new([string] $asked.command)
foreach ($argument in @($asked.args)) {
  $start.ArgumentList.Add([string] $argument)
}
$start.WorkingDirectory = [string] $asked.cwd
$start.UseShellExecute = $false
$start.RedirectStandardInput = $true
$start.RedirectStandardOutput = $true
$start.RedirectStandardError = $true

$process = [System.Diagnostics.Process]::Start($start)
$handle = $process.Handle
$process.StandardInput.Close()
$stdout = [System.IO.File]::Create([string] $asked.stdout)
$stderr = [System.IO.File]::Create([string] $asked.stderr)
$copies = [System.Threading.Tasks.Task[]] @(
  $process.StandardOutput.BaseStream.CopyToAsync($stdout),
  $process.StandardError.BaseStream.CopyToAsync($stderr)
)
$exited = $process.WaitForExit([int] $asked.timeout)
if (-not $exited) {
  $process.Kill($true)
  $process.WaitForExit()
}
[System.Threading.Tasks.Task]::WaitAll($copies)
$stdout.Close()
$stderr.Close()

$result = [ordered] @{
  status = if ($exited) { $process.ExitCode } else { $null }
  peakMemory = [CausetPeakMemory]::Of($handle)
}
$process.Dispose()
Set-Content -LiteralPath ([string] $asked.result) -Value ($result | ConvertTo-Json -Compress) -NoNewline
