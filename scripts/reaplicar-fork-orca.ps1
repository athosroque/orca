#Requires -Version 5.1
[CmdletBinding()]
param(
  [switch]$DryRun,
  [string]$TargetVersion = '',
  [switch]$SkipTests,
  [switch]$RestoreLatestBackup,
  [switch]$PushFork,
  [string]$ResourcesDir = 'C:\Users\athos\AppData\Local\Programs\orca\resources'
)

$ErrorActionPreference = 'Stop'

$script:ExitCode = 0
$script:RepoRoot = ''
$script:TempWorktree = $null
$script:ForkBaseVersion = '1.4.315'
$script:ForkBaseCommit = '6aa3a2aeef65267dc1e9a6dd6f259c98294621da'
$script:ResolvedEndpoint = '34717b7ace088deb8f7bb961dd749b0e9b88adaa'
$script:ResolvedHeadCommit = '66a421b7f547b99e5aca9acbeb79ff7c3d8c35d3'
$script:SmokeBot = 'Orca-Dev'

$script:PatchStack = @(
  [pscustomobject]@{ Pr = '#2'; Commit = '280c33238669a64bd266516047ba80bef550088e'; Title = 'feat(cli): expose chat current model in agent and bot listings'; Resolved = $false },
  [pscustomobject]@{ Pr = '#3'; Commit = '2a09cbf625809c5d13ece2c46b7ee05b3a6e593f'; Title = 'feat(cli): expose chat current effort in agent and bot listings'; Resolved = $false },
  [pscustomobject]@{ Pr = '#4'; Commit = '0bdeca22eaca9c146757db8752fd018c171e56a6'; Title = 'feat(cli): normalize default chat effort and expose effortSource in listings'; Resolved = $true },
  [pscustomobject]@{ Pr = '#5'; Commit = '5c1fbb723d01d6b6acb190ab4ee451d7cc9ca737'; Title = 'fix(right-sidebar): keep plugin panel selected across workspace changes'; Resolved = $true },
  [pscustomobject]@{ Pr = '#7'; Commit = 'c016500e816d01fcb9fe7e7a9132b44bb9a47b50'; Title = 'fix(worktrees): focus active structured chat on worktree activation'; Resolved = $false },
  [pscustomobject]@{ Pr = '#8'; Commit = '66a421b7f547b99e5aca9acbeb79ff7c3d8c35d3'; Title = 'fix(worktrees): focus running structured chat over setup terminals'; Resolved = $false }
)

$script:FocusedTests = @(
  'src/renderer/src/lib/workspace/activation/structured-chat-worktree-activation.test.ts',
  'src/renderer/src/components/right-sidebar/activity-bar/use-right-sidebar-tab-routing.test.tsx',
  'src/main/runtime/rpc/methods/bots-chats-model.test.ts',
  'src/main/runtime/agent-conversations/agent-conversation-model.test.ts',
  'src/main/runtime/rpc/methods/agent-conversations/agent-conversation-model-rpc.test.ts',
  'src/main/native-chat/agent-session-wire/host/structured-agent-session-live-model.test.ts',
  'src/main/acp/options/acp-live-options-effort.test.ts',
  'src/main/opencode/model-launch/opencode-config-model-efforts.test.ts'
)

function Fail {
  param(
    [Parameter(Mandatory = $true)][string]$Message,
    [int]$Code = 1
  )
  $ex = New-Object System.Exception($Message)
  $ex.Data['ExitCode'] = $Code
  throw $ex
}

function Write-Step {
  param([int]$Number, [string]$Text)
  Write-Host ''
  Write-Host ("[{0}/9] {1}" -f $Number, $Text) -ForegroundColor Cyan
}

function Write-Info {
  param([string]$Text)
  Write-Host ("  " + $Text)
}

function Get-Sha256File {
  param([Parameter(Mandatory = $true)][string]$Path)
  $hash = Get-FileHash -LiteralPath $Path -Algorithm SHA256
  return $hash.Hash.ToUpperInvariant()
}

function Get-TreeSha256 {
  param([Parameter(Mandatory = $true)][string]$Directory)
  $resolved = (Resolve-Path -LiteralPath $Directory).ProviderPath
  $root = $resolved.TrimEnd('\', '/')
  $files = @(Get-ChildItem -LiteralPath $root -Recurse -File -Force | Sort-Object FullName)
  $sha = [System.Security.Cryptography.SHA256]::Create()
  try {
    foreach ($file in $files) {
      $rel = $file.FullName.Substring($root.Length)
      $rel = $rel.TrimStart([char[]]@('\', '/')).Replace('\', '/')
      $nameBytes = [System.Text.Encoding]::UTF8.GetBytes($rel + "`n")
      [void]$sha.TransformBlock($nameBytes, 0, $nameBytes.Length, $null, 0)
      $stream = [System.IO.File]::Open($file.FullName, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::Read)
      try {
        $buffer = New-Object byte[] 1048576
        while (($read = $stream.Read($buffer, 0, $buffer.Length)) -gt 0) {
          [void]$sha.TransformBlock($buffer, 0, $read, $null, 0)
        }
      } finally {
        $stream.Close()
      }
    }
    [void]$sha.TransformFinalBlock((New-Object byte[] 0), 0, 0)
    return ([System.BitConverter]::ToString($sha.Hash) -replace '-', '').ToUpperInvariant()
  } finally {
    $sha.Dispose()
  }
}

function Test-FileWriteLocked {
  param([Parameter(Mandatory = $true)][string]$Path)
  try {
    $stream = [System.IO.File]::Open($Path, [System.IO.FileMode]::Open, [System.IO.FileAccess]::ReadWrite, [System.IO.FileShare]::None)
    $stream.Close()
    return $false
  } catch {
    return $true
  }
}

function Invoke-Capture {
  param(
    [Parameter(Mandatory = $true)][string]$ExePath,
    [string]$Arguments = '',
    [int]$TimeoutMs = 60000
  )
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = $ExePath
  $psi.Arguments = $Arguments
  $psi.UseShellExecute = $false
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $psi.CreateNoWindow = $true
  $psi.StandardOutputEncoding = [System.Text.Encoding]::UTF8
  $psi.StandardErrorEncoding = [System.Text.Encoding]::UTF8
  $process = New-Object System.Diagnostics.Process
  $process.StartInfo = $psi
  try {
    [void]$process.Start()
    $outTask = $process.StandardOutput.ReadToEndAsync()
    $errTask = $process.StandardError.ReadToEndAsync()
    $exited = $process.WaitForExit($TimeoutMs)
    if (-not $exited) {
      try { $process.Kill() } catch { }
      return [pscustomobject]@{ ExitCode = -1; Output = ''; ErrorOutput = ("timeout apos {0} ms" -f $TimeoutMs) }
    }
    $stdout = ''
    $stderr = ''
    try { $stdout = $outTask.Result } catch { }
    try { $stderr = $errTask.Result } catch { }
    return [pscustomobject]@{ ExitCode = $process.ExitCode; Output = $stdout; ErrorOutput = $stderr }
  } catch {
    return [pscustomobject]@{ ExitCode = -1; Output = ''; ErrorOutput = $_.Exception.Message }
  } finally {
    $process.Dispose()
  }
}

function Test-BotChatsJson {
  param([string]$JsonText)
  if ([string]::IsNullOrWhiteSpace($JsonText)) {
    return [pscustomobject]@{ Ok = $false; Error = 'saida JSON vazia'; Chats = 0; Model = 0; Effort = 0; EffortSource = 0 }
  }
  try {
    $doc = $JsonText | ConvertFrom-Json
  } catch {
    return [pscustomobject]@{ Ok = $false; Error = ("JSON invalido: " + $_.Exception.Message); Chats = 0; Model = 0; Effort = 0; EffortSource = 0 }
  }
  if ($null -eq $doc.ok -or -not $doc.ok) {
    return [pscustomobject]@{ Ok = $false; Error = 'resposta com ok diferente de true'; Chats = 0; Model = 0; Effort = 0; EffortSource = 0 }
  }
  if ($null -eq $doc.result -or $null -eq $doc.result.chats) {
    return [pscustomobject]@{ Ok = $false; Error = 'resposta sem result.chats'; Chats = 0; Model = 0; Effort = 0; EffortSource = 0 }
  }
  $chats = @($doc.result.chats)
  if ($chats.Count -eq 0) {
    return [pscustomobject]@{ Ok = $false; Error = 'nenhum chat retornado'; Chats = 0; Model = 0; Effort = 0; EffortSource = 0 }
  }
  $modelCount = 0
  $effortCount = 0
  $effortSourceCount = 0
  foreach ($chat in $chats) {
    $names = @($chat.PSObject.Properties | ForEach-Object { $_.Name })
    if (($names -contains 'model') -and ($null -ne $chat.model)) { $modelCount++ }
    if (($names -contains 'effort') -and ($null -ne $chat.effort)) { $effortCount++ }
    if (($names -contains 'effortSource') -and ($null -ne $chat.effortSource)) { $effortSourceCount++ }
  }
  if ($modelCount -lt 1 -or $effortCount -lt 1 -or $effortSourceCount -lt 1) {
    $err = ("campos model/effort/effortSource ausentes no JSON (chats={0}, model={1}, effort={2}, effortSource={3})" -f $chats.Count, $modelCount, $effortCount, $effortSourceCount)
    return [pscustomobject]@{ Ok = $false; Error = $err; Chats = $chats.Count; Model = $modelCount; Effort = $effortCount; EffortSource = $effortSourceCount }
  }
  return [pscustomobject]@{ Ok = $true; Error = ''; Chats = $chats.Count; Model = $modelCount; Effort = $effortCount; EffortSource = $effortSourceCount }
}

function Start-OrcaGui {
  param([Parameter(Mandatory = $true)][string]$GuiPath)
  $savedBackground = $env:ORCA_BACKGROUND_LAUNCH
  try {
    Remove-Item Env:\ORCA_BACKGROUND_LAUNCH -ErrorAction SilentlyContinue
    Start-Process -FilePath $GuiPath | Out-Null
  } finally {
    if ($null -ne $savedBackground) {
      $env:ORCA_BACKGROUND_LAUNCH = $savedBackground
    }
  }
}

function Get-OrcaCliPath {
  return (Join-Path $ResourcesDir 'bin\orca.exe')
}

function Get-OrcaGuiPath {
  return (Join-Path (Split-Path -Parent $ResourcesDir) 'Orca.exe')
}

function Remove-TempWorktree {
  if ([string]::IsNullOrWhiteSpace($script:TempWorktree)) {
    return
  }
  $path = $script:TempWorktree
  $script:TempWorktree = $null
  Write-Host ''
  Write-Host ("[9/9] Limpando worktree temporaria: " + $path) -ForegroundColor Cyan
  if (Test-Path -LiteralPath $path) {
    if (-not [string]::IsNullOrWhiteSpace($script:RepoRoot)) {
      & git.exe -C $script:RepoRoot worktree remove --force $path
      if (Test-Path -LiteralPath $path) {
        Remove-Item -LiteralPath $path -Recurse -Force -ErrorAction SilentlyContinue
      }
      & git.exe -C $script:RepoRoot worktree prune
    } else {
      Remove-Item -LiteralPath $path -Recurse -Force -ErrorAction SilentlyContinue
    }
  } elseif (-not [string]::IsNullOrWhiteSpace($script:RepoRoot)) {
    & git.exe -C $script:RepoRoot worktree prune
  }
  if (Test-Path -LiteralPath $path) {
    [Console]::Error.WriteLine("Aviso: nao foi possivel remover completamente a worktree temporaria: " + $path)
  } else {
    Write-Info 'Worktree temporaria removida.'
  }
}

function Invoke-RestoreLatestBackup {
  Write-Host '=== Restaurar backup mais recente do Orca ===' -ForegroundColor Cyan
  Write-Info ("Resources: " + $ResourcesDir)
  if (-not (Test-Path -LiteralPath $ResourcesDir)) {
    Fail ("Diretorio de resources nao encontrado: " + $ResourcesDir) 2
  }
  $backupFiles = @(Get-ChildItem -LiteralPath $ResourcesDir -Filter 'app.asar.bak-*' -File | Where-Object { $_.Name -match '^app\.asar\.bak-\d{8}-\d{6}$' } | Sort-Object Name -Descending)
  $chosenAsar = ''
  $chosenUnpacked = ''
  $chosenStamp = ''
  foreach ($bf in $backupFiles) {
    $stamp = $bf.Name.Substring('app.asar.bak-'.Length)
    $candidateUnpacked = Join-Path $ResourcesDir ('app.asar.unpacked.bak-' + $stamp)
    if (Test-Path -LiteralPath $candidateUnpacked) {
      $chosenAsar = $bf.FullName
      $chosenUnpacked = $candidateUnpacked
      $chosenStamp = $stamp
      break
    }
  }
  if ([string]::IsNullOrWhiteSpace($chosenAsar)) {
    Fail ("Nenhum backup completo (app.asar.bak-<timestamp> + app.asar.unpacked.bak-<timestamp>) encontrado em " + $ResourcesDir) 2
  }
  Write-Info ("Backup selecionado: " + $chosenStamp)
  Write-Info ("app.asar: " + $chosenAsar)
  Write-Info ("app.asar.unpacked: " + $chosenUnpacked)
  $expectedAsarHash = Get-Sha256File $chosenAsar
  $expectedUnpackedDigest = Get-TreeSha256 $chosenUnpacked
  Write-Info ("app.asar do backup: SHA256 " + $expectedAsarHash)
  Write-Info ("app.asar.unpacked do backup: digest SHA256 " + $expectedUnpackedDigest)
  if ($DryRun) {
    Write-Info 'DryRun: nenhum arquivo sera alterado.'
    return
  }
  $targetAsar = Join-Path $ResourcesDir 'app.asar'
  $targetUnpacked = Join-Path $ResourcesDir 'app.asar.unpacked'
  Write-Host ''
  Write-Host 'ATENCAO: feche o Orca completamente antes de restaurar o backup.' -ForegroundColor Yellow
  $answer = Read-Host 'Digite S para confirmar que o Orca esta fechado e continuar (qualquer outra entrada cancela)'
  if ([string]::IsNullOrWhiteSpace($answer) -or ($answer.Trim().ToUpperInvariant() -ne 'S')) {
    Fail 'Restauracao cancelada pelo usuario. Nada foi alterado.' 1
  }
  if ((Test-Path -LiteralPath $targetAsar) -and (Test-FileWriteLocked $targetAsar)) {
    Fail 'app.asar esta em uso (Orca aberto ou arquivo bloqueado). Feche o Orca completamente e rode novamente. Nada foi alterado.' 1
  }
  $stampNow = Get-Date -Format 'yyyyMMdd-HHmmss'
  $stageAsar = Join-Path $ResourcesDir ('app.asar.restore-' + $stampNow)
  $stageUnpacked = Join-Path $ResourcesDir ('app.asar.unpacked.restore-' + $stampNow)
  try {
    Copy-Item -LiteralPath $chosenAsar -Destination $stageAsar -Force
    if ((Get-Sha256File $stageAsar) -ne $expectedAsarHash) {
      throw 'SHA256 do app.asar em staging nao confere com o backup.'
    }
    Copy-Item -LiteralPath $chosenUnpacked -Destination $stageUnpacked -Recurse -Force
    if ((Get-TreeSha256 $stageUnpacked) -ne $expectedUnpackedDigest) {
      throw 'Digest SHA256 do app.asar.unpacked em staging nao confere com o backup.'
    }
    if (Test-Path -LiteralPath $targetUnpacked) {
      Remove-Item -LiteralPath $targetUnpacked -Recurse -Force
    }
    Rename-Item -LiteralPath $stageUnpacked -NewName 'app.asar.unpacked'
    if (Test-Path -LiteralPath $targetAsar) {
      Remove-Item -LiteralPath $targetAsar -Force
    }
    Move-Item -LiteralPath $stageAsar -Destination $targetAsar
    if ((Get-Sha256File $targetAsar) -ne $expectedAsarHash) {
      throw 'SHA256 final do app.asar nao confere com o backup.'
    }
    if ((Get-TreeSha256 $targetUnpacked) -ne $expectedUnpackedDigest) {
      throw 'Digest SHA256 final do app.asar.unpacked nao confere com o backup.'
    }
    Write-Info ("app.asar restaurado: SHA256 " + $expectedAsarHash)
    Write-Info ("app.asar.unpacked restaurado: digest SHA256 " + $expectedUnpackedDigest)
    $orcaCli = Get-OrcaCliPath
    if (Test-Path -LiteralPath $orcaCli) {
      $ver = Invoke-Capture -ExePath $orcaCli -Arguments '--version' -TimeoutMs 30000
      if ($ver.ExitCode -eq 0) {
        Write-Info ("orca.exe --version apos restauracao: " + $ver.Output.Trim())
      }
    }
    $orcaGui = Get-OrcaGuiPath
    if (Test-Path -LiteralPath $orcaGui) {
      Start-OrcaGui -GuiPath $orcaGui
      Write-Info ("Orca reaberto: " + $orcaGui)
    }
    Write-Host ''
    Write-Host ("Backup {0} restaurado com sucesso." -f $chosenStamp) -ForegroundColor Green
  } finally {
    if (Test-Path -LiteralPath $stageAsar) {
      Remove-Item -LiteralPath $stageAsar -Force -ErrorAction SilentlyContinue
    }
    if (Test-Path -LiteralPath $stageUnpacked) {
      Remove-Item -LiteralPath $stageUnpacked -Recurse -Force -ErrorAction SilentlyContinue
    }
  }
}

$scriptDir = $PSScriptRoot
if ([string]::IsNullOrWhiteSpace($scriptDir)) {
  $scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
}
$script:RepoRoot = Split-Path -Parent $scriptDir

try {
  if ($RestoreLatestBackup) {
    Invoke-RestoreLatestBackup
  } else {
    Write-Host '=== Reaplicar patches do fork Orca ===' -ForegroundColor Cyan
    if (-not (Test-Path -LiteralPath (Join-Path $script:RepoRoot '.git'))) {
      Fail ("Nao encontrei o repositorio git em " + $script:RepoRoot + ". Execute o script de dentro do clone do fork (scripts\reaplicar-fork-orca.ps1).") 2
    }
    foreach ($remote in @('origin', 'upstream')) {
      $remoteUrl = & git.exe -C $script:RepoRoot remote get-url $remote
      if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace(($remoteUrl -join ''))) {
        Fail ("Remote git '" + $remote + "' nao configurado em " + $script:RepoRoot + ".") 2
      }
    }
    Write-Info ("Repositorio: " + $script:RepoRoot)
    Write-Info ("Modo DryRun: " + [string][bool]$DryRun)

    Write-Step 1 'Detectar versao alvo'
    $orcaCli = Get-OrcaCliPath
    if ([string]::IsNullOrWhiteSpace($TargetVersion)) {
      if (-not (Test-Path -LiteralPath $orcaCli)) {
        Fail ("CLI do Orca instalado nao encontrado em " + $orcaCli + ". Use -TargetVersion para informar a versao alvo ou ajuste -ResourcesDir.") 2
      }
      $versionOutput = & $orcaCli --version
      if ($LASTEXITCODE -ne 0) {
        Fail ("orca.exe --version falhou (exit " + $LASTEXITCODE + ").") 2
      }
      $versionLines = @($versionOutput | ForEach-Object { ([string]$_).Trim() } | Where-Object { $_ -ne '' })
      if ($versionLines.Count -eq 0) {
        Fail 'orca.exe --version nao retornou nenhuma versao.' 2
      }
      $TargetVersion = $versionLines[0]
      Write-Info ("Versao detectada no Orca instalado: " + $TargetVersion)
    } else {
      $TargetVersion = $TargetVersion.Trim()
      Write-Info ("Versao alvo informada via -TargetVersion: " + $TargetVersion)
    }
    if ($TargetVersion.StartsWith('v') -or $TargetVersion.StartsWith('V')) {
      $TargetVersion = $TargetVersion.Substring(1)
    }
    if ($TargetVersion -notmatch '^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$') {
      Fail ("Versao alvo invalida: " + $TargetVersion + ". Esperado algo como 1.4.315.") 2
    }

    Write-Step 2 'Atualizar referencias do git (sem alterar a worktree principal)'
    & git.exe -C $script:RepoRoot fetch --quiet upstream --tags
    if ($LASTEXITCODE -ne 0) {
      Fail ("git fetch upstream --tags falhou (exit " + $LASTEXITCODE + "). Nada foi alterado.") 2
    }
    & git.exe -C $script:RepoRoot fetch --quiet origin
    if ($LASTEXITCODE -ne 0) {
      Fail ("git fetch origin falhou (exit " + $LASTEXITCODE + "). Nada foi alterado.") 2
    }
    Write-Info 'git fetch upstream --tags e git fetch origin concluidos.'

    Write-Step 3 ("Resolver tag oficial v" + $TargetVersion + " no upstream")
    $resolvedTag = ''
    $tagCommit = ''
    foreach ($candidateTag in @(("v" + $TargetVersion), $TargetVersion)) {
      $refName = "refs/tags/" + $candidateTag + "^{commit}"
      $revOut = & git.exe -C $script:RepoRoot rev-parse --verify --quiet $refName
      if ($LASTEXITCODE -eq 0 -and -not [string]::IsNullOrWhiteSpace(($revOut -join ''))) {
        $tagCommit = (($revOut | Select-Object -First 1) + '').Trim()
        $resolvedTag = $candidateTag
        break
      }
    }
    if ([string]::IsNullOrWhiteSpace($tagCommit)) {
      Fail ("Tag oficial v" + $TargetVersion + " (ou " + $TargetVersion + ") nao encontrada no upstream. Nada foi alterado. Verifique se o Orca oficial foi atualizado e se a tag ja foi publicada em stablyai/orca.") 3
    }
    Write-Info ("Tag resolvida: " + $resolvedTag + " -> " + $tagCommit)

    Write-Step 4 'Reaplicar patches do fork em worktree temporaria'
    $timestamp = Get-Date -Format 'yyyyMMdd-HHmmss'
    $tempBase = [System.IO.Path]::GetTempPath()
    $tempPath = Join-Path $tempBase ("orca-fork-reaplicar-" + $timestamp)
    if (Test-Path -LiteralPath $tempPath) {
      $tempPath = $tempPath + '-' + $PID
    }
    $script:TempWorktree = $tempPath
    & git.exe -C $script:RepoRoot worktree add --detach --quiet $tempPath $tagCommit
    if ($LASTEXITCODE -ne 0) {
      Fail ("git worktree add falhou (exit " + $LASTEXITCODE + "). Nada no Orca instalado foi alterado.") 4
    }
    Write-Info ("Worktree temporaria: " + $tempPath)
    $resolvedMode = ($tagCommit -eq $script:ForkBaseCommit)
    if ($resolvedMode) {
      Write-Info ("Modo resolvido: alvo e a base " + $script:ForkBaseVersion + " ja integrada na main do fork; patches com conflito historico usam a resolucao de " + $script:ResolvedEndpoint.Substring(0, 12) + ".")
    } else {
      Write-Info 'Alvo diferente da base integrada no fork; aplicando cherry-pick dos commits originais com aborto seguro em conflito.'
    }

    $appliedPatches = 0
    foreach ($patch in $script:PatchStack) {
      $shortCommit = $patch.Commit.Substring(0, 12)
      & git.exe -C $tempPath merge-base --is-ancestor $patch.Commit $tagCommit
      if ($LASTEXITCODE -eq 0) {
        Write-Info ("PR " + $patch.Pr + " (" + $shortCommit + ") ja esta presente no alvo (commit ancestral); pulando.")
        continue
      }
      if ($resolvedMode -and $patch.Resolved) {
        $files = @(& git.exe -C $tempPath diff-tree --no-commit-id --name-only -r $patch.Commit)
        $files = @($files | ForEach-Object { ([string]$_).Trim() } | Where-Object { $_ -ne '' })
        if ($files.Count -eq 0) {
          Fail ("Nao foi possivel listar arquivos do PR " + $patch.Pr + " (" + $shortCommit + ").") 4
        }
        Write-Info ("PR " + $patch.Pr + " (" + $shortCommit + ") => versao resolvida de " + $files.Count + " arquivo(s) a partir de " + $script:ResolvedEndpoint.Substring(0, 12))
        $checkoutArgs = @('-C', $tempPath, 'checkout', $script:ResolvedEndpoint, '--') + $files
        & git.exe @checkoutArgs
        if ($LASTEXITCODE -ne 0) {
          $fileList = $files -join ', '
          Fail ("Conflito/falha ao reaplicar PR " + $patch.Pr + " (commit " + $shortCommit + " - " + $patch.Title + ").`nArquivos: " + $fileList + "`nNada no Orca instalado foi alterado. Peca ao Orca-Dev para revisar o sync do PR " + $patch.Pr + " com a base " + $script:ForkBaseVersion + " e atualizar o script.") 4
        }
        & git.exe -C $tempPath add -A
        if ($LASTEXITCODE -ne 0) {
          Fail ("git add falhou ao reaplicar PR " + $patch.Pr + " (" + $shortCommit + ").") 4
        }
        & git.exe -C $tempPath -c 'user.name=Orca Fork Sync' -c 'user.email=fork-sync@localhost' commit -C $patch.Commit
        if ($LASTEXITCODE -ne 0) {
          Fail ("Nao foi possivel criar o commit resolvido do PR " + $patch.Pr + " (" + $shortCommit + "); talvez o patch ja esteja aplicado.") 4
        }
      } else {
        Write-Info ("PR " + $patch.Pr + " (" + $shortCommit + ") => cherry-pick: " + $patch.Title)
        & git.exe -C $tempPath -c 'user.name=Orca Fork Sync' -c 'user.email=fork-sync@localhost' cherry-pick $patch.Commit
        if ($LASTEXITCODE -ne 0) {
          $conflictFiles = @(& git.exe -C $tempPath diff --name-only --diff-filter=U)
          $conflictFiles = @($conflictFiles | ForEach-Object { ([string]$_).Trim() } | Where-Object { $_ -ne '' })
          & git.exe -C $tempPath cherry-pick --abort
          $filesText = '(nenhum arquivo em conflito listado; veja a mensagem do git acima)'
          if ($conflictFiles.Count -gt 0) {
            $filesText = $conflictFiles -join ', '
          }
          Fail ("Conflito ao reaplicar PR " + $patch.Pr + " (commit " + $shortCommit + " - " + $patch.Title + ").`nArquivos em conflito: " + $filesText + "`nO cherry-pick foi abortado e a worktree temporaria sera removida. Nada no Orca instalado foi alterado.`nInstrucao: peca ao Orca-Dev para resolver o conflito do PR " + $patch.Pr + " (" + $shortCommit + ") no(s) arquivo(s) " + $filesText + " sobre a versao " + $TargetVersion + " do upstream e atualizar a main do fork; depois rode este script novamente.") 4
        }
      }
      $appliedPatches++
      Write-Info ("PR " + $patch.Pr + " aplicado com sucesso.")
    }

    Write-Step 5 'Validar arvore reaplicada'
    $dirtyLines = @(& git.exe -C $tempPath status --porcelain)
    $dirtyLines = @($dirtyLines | Where-Object { ([string]$_).Trim() -ne '' })
    if ($dirtyLines.Count -gt 0) {
      Fail ("Worktree temporaria ficou suja apos reaplicar os patches:`n" + ($dirtyLines -join "`n")) 4
    }
    $commitCountRaw = & git.exe -C $tempPath rev-list --count ($tagCommit + '..HEAD')
    $commitCount = -1
    if ($LASTEXITCODE -eq 0) {
      $commitCount = [int]((($commitCountRaw | Select-Object -First 1) + '').Trim())
    }
    if ($commitCount -ne $appliedPatches) {
      Fail ("Quantidade de commits reaplicados (" + $commitCount + ") difere do esperado (" + $appliedPatches + ").") 4
    }
    Write-Info ("Commits reaplicados sobre " + $tagCommit.Substring(0, 12) + ": " + $commitCount)
    & git.exe -C $tempPath log --oneline ($tagCommit + '..HEAD')
    if ($resolvedMode) {
      $headTree = ((& git.exe -C $tempPath rev-parse 'HEAD^{tree}') | Select-Object -First 1).Trim()
      $expectedTree = ((& git.exe -C $tempPath rev-parse ($script:ResolvedHeadCommit + '^{tree}')) | Select-Object -First 1).Trim()
      if ($headTree -ne $expectedTree) {
        & git.exe -C $tempPath diff --stat $script:ResolvedHeadCommit HEAD
        Fail ("A arvore reaplicada difere do commit esperado " + $script:ResolvedHeadCommit.Substring(0, 12) + ". O manifesto de patches do script pode estar desatualizado.") 4
      }
      Write-Info ("Arvore reaplicada identica a " + $script:ResolvedHeadCommit.Substring(0, 12) + " (verificacao de integridade OK).")
    }

    if ($DryRun) {
      Write-Step 6 'Testes focados (pulados no DryRun)'
      Write-Info 'DryRun: testes focados nao executados.'
      Write-Step 7 'Compilacao (pulada no DryRun)'
      Write-Info 'DryRun: pnpm build:win nao executado.'
      if ($PushFork) {
        Write-Info 'DryRun: -PushFork ignorado (nenhum push sera feito).'
      }
      Write-Step 8 'Swap do Orca instalado (pulado no DryRun)'
      Write-Info 'DryRun: app.asar e app.asar.unpacked instalados nao foram tocados.'
      Write-Host ''
      Write-Host ("DryRun concluido com sucesso: versao " + $TargetVersion + ", tag " + $resolvedTag + " resolvida, " + $appliedPatches + " patch(es) reaplicado(s) sem conflito.") -ForegroundColor Green
    } else {
      Write-Step 6 'Rodar testes focados dos patches do fork'
      $env:ORCA_BACKGROUND_LAUNCH = '1'
      Write-Info 'Preparando dependencias da worktree temporaria (pnpm install --frozen-lockfile)...'
      Push-Location -LiteralPath $tempPath
      try {
        & pnpm.cmd install --frozen-lockfile
        $installCode = $LASTEXITCODE
      } finally {
        Pop-Location
      }
      if ($installCode -ne 0) {
        Fail ("pnpm install falhou na worktree temporaria (exit " + $installCode + "). Nada no Orca instalado foi alterado.") 5
      }
      $mobileDir = Join-Path $tempPath 'mobile'
      if (Test-Path -LiteralPath (Join-Path $mobileDir 'package.json')) {
        Write-Info 'Preparando dependencias de mobile (workspace independente)...'
        Push-Location -LiteralPath $mobileDir
        try {
          & pnpm.cmd install --frozen-lockfile
          $mobileInstallCode = $LASTEXITCODE
        } finally {
          Pop-Location
        }
        if ($mobileInstallCode -ne 0) {
          Fail ("pnpm install em mobile falhou (exit " + $mobileInstallCode + "). Nada no Orca instalado foi alterado.") 5
        }
      }
      $nativeRoot = Join-Path $tempPath 'native'
      $sourceNativeRoot = Join-Path $script:RepoRoot 'native'
      if ((Test-Path -LiteralPath $nativeRoot) -and (Test-Path -LiteralPath $sourceNativeRoot)) {
        foreach ($nativeDir in @(Get-ChildItem -LiteralPath $sourceNativeRoot -Directory)) {
          $srcBuild = Join-Path $nativeDir.FullName '.build'
          if (Test-Path -LiteralPath $srcBuild) {
            $dstBuild = Join-Path (Join-Path $nativeRoot $nativeDir.Name) '.build'
            if (-not (Test-Path -LiteralPath $dstBuild)) {
              Copy-Item -LiteralPath $srcBuild -Destination $dstBuild -Recurse -Force -ErrorAction SilentlyContinue
              if ($?) {
                Write-Info ("Cache nativo reutilizado: native\" + $nativeDir.Name + "\.build")
              }
            }
          }
        }
      }
      if ($SkipTests) {
        Write-Info 'Testes focados pulados por -SkipTests.'
      } else {
        foreach ($testFile in $script:FocusedTests) {
          if (-not (Test-Path -LiteralPath (Join-Path $tempPath $testFile))) {
            Fail ("Arquivo de teste focado nao encontrado na worktree: " + $testFile + ". Ajuste a lista FocusedTests no script.") 5
          }
        }
        $testArgs = @('test') + $script:FocusedTests + @('--maxWorkers=2')
        Push-Location -LiteralPath $tempPath
        try {
          & pnpm.cmd @testArgs
          $testCode = $LASTEXITCODE
        } finally {
          Pop-Location
        }
        if ($testCode -ne 0) {
          Fail ("Testes focados falharam (exit " + $testCode + "). Nada no Orca instalado foi alterado.") 5
        }
        Write-Info ("Testes focados passaram: " + $script:FocusedTests.Count + " arquivo(s).")
      }

      Write-Step 7 'Compilar no Windows (pnpm build:win)'
      $env:ORCA_REUSE_PREPARED_NATIVE_RUNTIME = '1'
      Push-Location -LiteralPath $tempPath
      try {
        & pnpm.cmd build:win
        $buildCode = $LASTEXITCODE
      } finally {
        Pop-Location
      }
      if ($buildCode -ne 0) {
        Fail ("pnpm build:win falhou (exit " + $buildCode + "). Nada no Orca instalado foi alterado.") 6
      }
      $builtAsar = Join-Path $tempPath 'dist\win-unpacked\resources\app.asar'
      $builtUnpacked = Join-Path $tempPath 'dist\win-unpacked\resources\app.asar.unpacked'
      $builtCli = Join-Path $tempPath 'dist\win-unpacked\resources\bin\orca.exe'
      if (-not (Test-Path -LiteralPath $builtAsar)) {
        Fail ("Build terminou mas app.asar nao foi encontrado em " + $builtAsar + ".") 6
      }
      if (-not (Test-Path -LiteralPath $builtUnpacked)) {
        Fail ("Build terminou mas app.asar.unpacked nao foi encontrado em " + $builtUnpacked + ".") 6
      }
      $builtAsarHash = Get-Sha256File $builtAsar
      Write-Info ("app.asar gerado: " + (Get-Item -LiteralPath $builtAsar).Length + " bytes, SHA256 " + $builtAsarHash)
      Write-Info 'Calculando digest SHA256 da arvore app.asar.unpacked gerada (pode levar alguns segundos)...'
      $builtUnpackedDigest = Get-TreeSha256 $builtUnpacked
      Write-Info ("app.asar.unpacked gerado: digest SHA256 " + $builtUnpackedDigest)
      if (Test-Path -LiteralPath $builtCli) {
        $preVersion = Invoke-Capture -ExePath $builtCli -Arguments '--version' -TimeoutMs 30000
        if (($preVersion.ExitCode -ne 0) -or ($preVersion.Output.Trim() -ne $TargetVersion)) {
          Fail ("Smoke --version do artefato gerado falhou: exit " + $preVersion.ExitCode + ", saida '" + $preVersion.Output.Trim() + "', esperado '" + $TargetVersion + "'. Nada no Orca instalado foi alterado.") 6
        }
        Write-Info ("Smoke do artefato --version OK: " + $preVersion.Output.Trim())
        $preChats = Invoke-Capture -ExePath $builtCli -Arguments ("bot chats --bot " + $script:SmokeBot + " --json") -TimeoutMs 30000
        if ($preChats.ExitCode -eq 0) {
          $preCheck = Test-BotChatsJson -JsonText $preChats.Output
          if (-not $preCheck.Ok) {
            Fail ("Smoke bot chats do artefato gerado falhou na validacao dos campos model/effort: " + $preCheck.Error + ". Nada no Orca instalado foi alterado.") 6
          }
          Write-Info ("Smoke do artefato bot chats OK: chats=" + $preCheck.Chats + ", model=" + $preCheck.Model + ", effort=" + $preCheck.Effort + ", effortSource=" + $preCheck.EffortSource)
        } else {
          Write-Info ("Aviso: smoke pre-swap de bot chats nao pode consultar o runtime agora (exit " + $preChats.ExitCode + "); sera validado apos reabrir o Orca.")
        }
      } else {
        Write-Info 'Aviso: CLI do artefato gerado nao encontrada em dist\win-unpacked\resources\bin\orca.exe; smoke pre-swap pulado.'
      }
      if ($PushFork) {
        $branchName = 'athosroque/sync-upstream-v' + ($TargetVersion -replace '\.', '-')
        Write-Info ("-PushFork ativo: empurrando HEAD para origin/" + $branchName + "...")
        & git.exe -C $tempPath push origin ("HEAD:refs/heads/" + $branchName)
        if ($LASTEXITCODE -ne 0) {
          Fail ("git push da branch sincronizada " + $branchName + " falhou (exit " + $LASTEXITCODE + "). Nada no Orca instalado foi alterado. Verifique permissoes/credenciais do fork.") 8
        }
        Write-Info ("Branch sincronizada empurrada para o fork: " + $branchName)
      } else {
        Write-Info 'Push nao solicitado: nenhum push sera feito (use -PushFork para publicar a branch sincronizada).'
      }

      Write-Step 8 'Swap seguro do Orca instalado (backup + SHA256 + smoke + reabrir)'
      $targetAsar = Join-Path $ResourcesDir 'app.asar'
      $targetUnpacked = Join-Path $ResourcesDir 'app.asar.unpacked'
      if (-not (Test-Path -LiteralPath $ResourcesDir)) {
        Fail ("Diretorio da instalacao do Orca nao encontrado: " + $ResourcesDir) 2
      }
      if (-not (Test-Path -LiteralPath $targetAsar)) {
        Fail ("Instalacao incompleta: app.asar nao encontrado em " + $ResourcesDir + ".") 2
      }
      if (-not (Test-Path -LiteralPath $targetUnpacked)) {
        Fail ("Instalacao incompleta: app.asar.unpacked nao encontrado em " + $ResourcesDir + ".") 2
      }
      $oldAsarHash = Get-Sha256File $targetAsar
      Write-Info ("app.asar instalado atual: SHA256 " + $oldAsarHash)
      Write-Info 'Calculando digest SHA256 da arvore app.asar.unpacked instalada (pode levar alguns segundos)...'
      $oldUnpackedDigest = Get-TreeSha256 $targetUnpacked
      Write-Info ("app.asar.unpacked instalado atual: digest SHA256 " + $oldUnpackedDigest)
      Write-Host ''
      Write-Host 'ATENCAO: feche o Orca completamente antes de continuar. O script vai substituir app.asar e app.asar.unpacked.' -ForegroundColor Yellow
      $answer = Read-Host 'Digite S para confirmar que o Orca esta fechado e continuar (qualquer outra entrada cancela)'
      if ([string]::IsNullOrWhiteSpace($answer) -or ($answer.Trim().ToUpperInvariant() -ne 'S')) {
        Fail 'Operacao cancelada pelo usuario. Nada no Orca instalado foi alterado.' 1
      }
      if (Test-FileWriteLocked $targetAsar) {
        Fail 'app.asar esta em uso (Orca ainda aberto ou arquivo bloqueado). Feche o Orca completamente e rode este script novamente. Nada foi alterado.' 1
      }
      $swapStamp = Get-Date -Format 'yyyyMMdd-HHmmss'
      $stageAsar = Join-Path $ResourcesDir ('app.asar.new-' + $swapStamp)
      $stageUnpacked = Join-Path $ResourcesDir ('app.asar.unpacked.new-' + $swapStamp)
      $backupAsar = Join-Path $ResourcesDir ('app.asar.bak-' + $swapStamp)
      $backupUnpacked = Join-Path $ResourcesDir ('app.asar.unpacked.bak-' + $swapStamp)
      try {
        Write-Info ("Copiando artefato novo para staging: " + $builtAsar)
        Copy-Item -LiteralPath $builtAsar -Destination $stageAsar -Force
        if ((Get-Sha256File $stageAsar) -ne $builtAsarHash) {
          throw 'SHA256 do app.asar em staging nao confere com o artefato gerado.'
        }
        Copy-Item -LiteralPath $builtUnpacked -Destination $stageUnpacked -Recurse -Force
        if ((Get-TreeSha256 $stageUnpacked) -ne $builtUnpackedDigest) {
          throw 'Digest SHA256 do app.asar.unpacked em staging nao confere com o artefato gerado.'
        }
        Write-Info 'Criando backup do app.asar atual...'
        Copy-Item -LiteralPath $targetAsar -Destination $backupAsar -Force
        if ((Get-Sha256File $backupAsar) -ne $oldAsarHash) {
          throw 'SHA256 do backup do app.asar nao confere com o original.'
        }
        if (Test-Path -LiteralPath $backupUnpacked) {
          throw ("Backup ja existe: " + $backupUnpacked)
        }
        Write-Info 'Criando backup do app.asar.unpacked atual (rename)...'
        Rename-Item -LiteralPath $targetUnpacked -NewName (Split-Path -Leaf $backupUnpacked)
        Write-Info 'Aplicando novos artefatos...'
        Rename-Item -LiteralPath $stageUnpacked -NewName 'app.asar.unpacked'
        Remove-Item -LiteralPath $targetAsar -Force
        Move-Item -LiteralPath $stageAsar -Destination $targetAsar
        $newAsarHash = Get-Sha256File $targetAsar
        if ($newAsarHash -ne $builtAsarHash) {
          throw ("SHA256 final do app.asar nao confere: " + $newAsarHash + " != " + $builtAsarHash)
        }
        $newUnpackedDigest = Get-TreeSha256 $targetUnpacked
        if ($newUnpackedDigest -ne $builtUnpackedDigest) {
          throw ("Digest SHA256 final do app.asar.unpacked nao confere: " + $newUnpackedDigest + " != " + $builtUnpackedDigest)
        }
        Write-Info ("app.asar atualizado: SHA256 " + $newAsarHash)
        Write-Info ("app.asar.unpacked atualizado: digest SHA256 " + $newUnpackedDigest)
        $postVersion = Invoke-Capture -ExePath $orcaCli -Arguments '--version' -TimeoutMs 30000
        if (($postVersion.ExitCode -ne 0) -or ($postVersion.Output.Trim() -ne $TargetVersion)) {
          throw ("Smoke pos-swap orca.exe --version falhou: exit " + $postVersion.ExitCode + ", saida '" + $postVersion.Output.Trim() + "', esperado '" + $TargetVersion + "'")
        }
        Write-Info ("Smoke pos-swap orca.exe --version OK: " + $postVersion.Output.Trim())
      } catch {
        $failure = $_.Exception.Message
        Write-Host ("  Falha durante swap/validacao: " + $failure) -ForegroundColor Red
        $rollbackOk = $true
        $rollbackDetail = ''
        try {
          if (Test-Path -LiteralPath $backupUnpacked) {
            if (Test-Path -LiteralPath $targetUnpacked) {
              Remove-Item -LiteralPath $targetUnpacked -Recurse -Force -ErrorAction SilentlyContinue
            }
            Rename-Item -LiteralPath $backupUnpacked -NewName 'app.asar.unpacked' -ErrorAction Stop
          }
          if (Test-Path -LiteralPath $backupAsar) {
            Copy-Item -LiteralPath $backupAsar -Destination $targetAsar -Force -ErrorAction Stop
          }
          $restoredHash = Get-Sha256File $targetAsar
          if ($restoredHash -ne $oldAsarHash) {
            throw ("SHA256 restaurado do app.asar nao confere: " + $restoredHash + " != " + $oldAsarHash)
          }
          if (-not (Test-Path -LiteralPath $targetUnpacked)) {
            throw 'app.asar.unpacked restaurado nao encontrado.'
          }
          $restoredDigest = Get-TreeSha256 $targetUnpacked
          if ($restoredDigest -ne $oldUnpackedDigest) {
            throw ("Digest restaurado do app.asar.unpacked nao confere: " + $restoredDigest + " != " + $oldUnpackedDigest)
          }
          Write-Info 'Rollback automatico aplicado com sucesso; Orca instalado voltou ao estado anterior.'
        } catch {
          $rollbackOk = $false
          $rollbackDetail = $_.Exception.Message
          [Console]::Error.WriteLine("ERRO no rollback automatico: " + $rollbackDetail)
        }
        if ($rollbackOk) {
          Fail ("Swap falhou e o backup foi restaurado automaticamente. Detalhe: " + $failure) 7
        } else {
          Fail ("Swap falhou e o rollback automatico tambem falhou (" + $rollbackDetail + "). Backups preservados em " + $backupAsar + " e " + $backupUnpacked + ". Feche o Orca e rode o script com -RestoreLatestBackup. Detalhe original: " + $failure) 7
        }
      } finally {
        if (Test-Path -LiteralPath $stageAsar) {
          Remove-Item -LiteralPath $stageAsar -Force -ErrorAction SilentlyContinue
        }
        if (Test-Path -LiteralPath $stageUnpacked) {
          Remove-Item -LiteralPath $stageUnpacked -Recurse -Force -ErrorAction SilentlyContinue
        }
      }
      Write-Info ("Backups preservados: " + $backupAsar + " e " + $backupUnpacked)
      Write-Info 'Reabrindo o Orca...'
      $orcaGui = Get-OrcaGuiPath
      if (Test-Path -LiteralPath $orcaGui) {
        Start-OrcaGui -GuiPath $orcaGui
        Write-Info ("Orca reaberto: " + $orcaGui)
      } else {
        Write-Host ("  Aviso: executavel da GUI nao encontrado em " + $orcaGui + "; reabra o Orca manualmente.") -ForegroundColor Yellow
      }
      Write-Info 'Aguardando o runtime do Orca e validando bot chats (model/effort/effortSource)...'
      $postChats = $null
      $lastSmokeError = ''
      $deadline = (Get-Date).AddSeconds(120)
      while ((Get-Date) -lt $deadline) {
        $attempt = Invoke-Capture -ExePath $orcaCli -Arguments ("bot chats --bot " + $script:SmokeBot + " --json") -TimeoutMs 30000
        if ($attempt.ExitCode -eq 0) {
          $check = Test-BotChatsJson -JsonText $attempt.Output
          if ($check.Ok) {
            $postChats = $check
            break
          }
          $lastSmokeError = $check.Error
          break
        }
        $lastSmokeError = ("exit " + $attempt.ExitCode + ": " + $attempt.ErrorOutput.Trim())
        Start-Sleep -Seconds 2
      }
      if ($null -eq $postChats) {
        Fail ("Smoke pos-swap de 'orca.exe bot chats --bot " + $script:SmokeBot + " --json' falhou apos reabrir o Orca: " + $lastSmokeError + ". O app instalado ja esta com o artefato novo; backups em " + $backupAsar + " e " + $backupUnpacked + ". Para voltar ao backup, feche o Orca e rode o script com -RestoreLatestBackup.") 7
      }
      Write-Info ("Smoke pos-swap bot chats OK: chats=" + $postChats.Chats + ", model=" + $postChats.Model + ", effort=" + $postChats.Effort + ", effortSource=" + $postChats.EffortSource)
      Write-Host ''
      Write-Host ("Concluido: Orca " + $TargetVersion + " atualizado com os " + $appliedPatches + " patches do fork.") -ForegroundColor Green
      Write-Host ("Backups: " + $backupAsar + " e " + $backupUnpacked)
      Write-Host 'Para restaurar o backup mais recente: rode o script com -RestoreLatestBackup.'
    }
  }
} catch {
  $ex = $_.Exception
  $code = 1
  if ($null -ne $ex -and $null -ne $ex.Data -and $ex.Data.Contains('ExitCode')) {
    $code = [int]$ex.Data['ExitCode']
  }
  $script:ExitCode = $code
  [Console]::Error.WriteLine('')
  [Console]::Error.WriteLine(("ERRO: " + $ex.Message))
} finally {
  Remove-TempWorktree
}

exit $script:ExitCode
