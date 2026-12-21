# Reaplicar os patches do fork Orca no Windows

Atualize o Orca oficial normalmente, feche-o completamente e rode o comando abaixo no PowerShell.
O script detecta a versao instalada, busca a tag oficial correspondente, reaplica os patches do fork
(PRs #2-#5 e #7-#8) em uma worktree temporaria, roda os testes focados, compila (`pnpm build:win`),
cria backup datado de `app.asar`/`app.asar.unpacked`, valida SHA256, faz swap com rollback automatico,
roda smoke (`orca.exe --version` e `orca.exe bot chats --bot Orca-Dev --json`) e reabre o Orca.

## Uso normal (um comando)

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "C:\Users\athos\src\orca\scripts\reaplicar-fork-orca.ps1"
```

## Simulacao segura (sem compilar e sem tocar no Orca instalado)

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "C:\Users\athos\src\orca\scripts\reaplicar-fork-orca.ps1" -DryRun
```

## Restaurar o backup mais recente

Feche o Orca completamente antes de rodar; o script pede confirmacao e valida SHA256.

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "C:\Users\athos\src\orca\scripts\reaplicar-fork-orca.ps1" -RestoreLatestBackup
```

## Parametros opcionais

- `-TargetVersion 1.4.316`: sobrescreve a versao alvo detectada pelo `orca.exe --version`.
- `-SkipTests`: pula os testes focados (por padrao eles rodam).
- `-PushFork`: publica a branch sincronizada `athosroque/sync-upstream-v<versao>` no fork (nunca faz push sem essa flag).
- `-DryRun`: faz deteccao, fetch, resolucao da tag, worktree temporaria e simulacao dos patches; nao compila, nao roda testes e nao toca no Orca instalado.
- `-RestoreLatestBackup`: restaura o par de backup mais recente (`app.asar.bak-<timestamp>` + `app.asar.unpacked.bak-<timestamp>`).

## Observacoes

- Logs de falha de conflito mostram o PR/commit e os arquivos; nesse caso nada no Orca instalado e alterado e a worktree temporaria e removida.
- Backups ficam em `C:\Users\athos\AppData\Local\Programs\orca\resources` e nao sao apagados pelo script.
- Codigos de saida: `0` sucesso; `1` cancelado/falha geral; `2` ambiente/parametros; `3` tag nao encontrada; `4` conflito/manifesto; `5` testes/dependencias; `6` build/smoke do artefato; `7` swap/smoke pos-swap; `8` push.
