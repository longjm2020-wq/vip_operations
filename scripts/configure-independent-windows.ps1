#Requires -Version 5.1
#Requires -RunAsAdministrator
[CmdletBinding(SupportsShouldProcess=$true, ConfirmImpact='High', DefaultParameterSetName='Inspect')]
param(
    [Parameter(Mandatory=$true, ParameterSetName='Child')]
    [switch]$EnableChild,
    [Parameter(Mandatory=$true, ParameterSetName='Guest')]
    [ValidatePattern('^[A-Za-z0-9][A-Za-z0-9_-]{0,47}$')]
    [string]$NewVM,
    [Parameter(Mandatory=$true, ParameterSetName='Guest')]
    [string]$InstallISO,
    [Parameter(Mandatory=$true, ParameterSetName='Guest')]
    [string]$SwitchName,
    [Parameter(ParameterSetName='Guest')]
    [ValidateRange(4,32)][int]$MemoryGB=8,
    [Parameter(ParameterSetName='Guest')]
    [ValidateRange(2,8)][int]$Cores=4
)
$ErrorActionPreference='Stop'
if (-not ('Xuti.ChildSession' -as [type])) {
    Add-Type -TypeDefinition @'
using System.Runtime.InteropServices;
namespace Xuti {
    public static class ChildSession {
        [DllImport("wtsapi32.dll",SetLastError=true)]
        public static extern bool WTSIsChildSessionsEnabled(out bool enabled);
        [DllImport("wtsapi32.dll",SetLastError=true)]
        public static extern bool WTSEnableChildSessions(bool enabled);
    }
}
'@
}
$enabled=$false
if (-not [Xuti.ChildSession]::WTSIsChildSessionsEnabled([ref]$enabled)) { throw 'Windows child session query failed.' }
if ($PSCmdlet.ParameterSetName -eq 'Inspect') {
    [pscustomobject]@{ChildSessionEnabled=$enabled; HyperVCmdlets=[bool](Get-Command Get-VM -ErrorAction SilentlyContinue); VMConnect=(Test-Path -LiteralPath "$env:SystemRoot\System32\vmconnect.exe")}
    return
}
if ($EnableChild) {
    if (-not $enabled -and $PSCmdlet.ShouldProcess('Local computer','Enable Windows child sessions')) {
        if (-not [Xuti.ChildSession]::WTSEnableChildSessions($true)) { throw 'Enable child sessions failed.' }
        if (-not [Xuti.ChildSession]::WTSIsChildSessionsEnabled([ref]$enabled) -or -not $enabled) { throw 'Child session verification failed.' }
    }
    return
}
# Explicit creation only. Do not modify existing guests, log on, or change firewall or network policy.
$iso=Get-Item -LiteralPath $InstallISO
if ($iso.PSIsContainer -or $iso.Extension -ne '.iso' -or $iso.FullName -notmatch '^[A-Za-z]:\\') { throw 'Choose a local Windows installer ISO.' }
$switches=@(Get-VMSwitch | Where-Object { $_.Name -eq $SwitchName })
if ($switches.Count -ne 1) { throw 'Choose one existing Hyper-V network switch.' }
if (Get-VM | Where-Object { $_.Name -eq $NewVM }) { throw 'A VM already has this name.' }
$disk=Join-Path (Get-VMHost).VirtualHardDiskPath ($NewVM+'.vhdx')
if (Test-Path -LiteralPath $disk) { throw 'The destination disk already exists.' }
if (-not $PSCmdlet.ShouldProcess($NewVM,'Create a new generation 2 Hyper-V guest with a dynamic 80 GB disk and mount the selected ISO')) { return }
$guest=New-VM -Name $NewVM -Generation 2 -MemoryStartupBytes ($MemoryGB*1GB) -NewVHDPath $disk -NewVHDSizeBytes 80GB -SwitchName $switches[0].Name
try {
    Set-VMProcessor -VM $guest -Count $Cores
    Set-VMKeyProtector -VM $guest -NewLocalKeyProtector
    Enable-VMTPM -VM $guest
    $dvd=Add-VMDvdDrive -VM $guest -Path $iso.FullName -Passthru
    Set-VMFirmware -VM $guest -FirstBootDevice $dvd -EnableSecureBoot On
    Get-VM -Id $guest.Id | Select-Object Name,Id,State,ProcessorCount,MemoryStartup
} catch {
    Write-Warning ('Guest '+$guest.Name+' is partially configured. Inspect it in Hyper-V Manager before proceeding.')
    throw
}
