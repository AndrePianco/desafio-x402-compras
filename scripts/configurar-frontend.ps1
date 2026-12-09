<#
  Gera frontend/public/config.json a partir de infra/cdk-outputs.json, para
  rodar o frontend local (npm run dev:frontend) contra a API na AWS.
  Nenhum valor e segredo. O arquivo e ignorado pelo git.
#>
$ErrorActionPreference = "Stop"
$raiz = Split-Path $PSScriptRoot -Parent
$s = (Get-Content (Join-Path $raiz "infra\cdk-outputs.json") -Raw | ConvertFrom-Json).X402Compras
$cfg = [ordered]@{
  region = "us-east-1"; userPoolId = $s.UserPoolId; userPoolClientId = $s.UserPoolClientId
  apiUrl = $s.ApiUrl; sellerUrl = $s.SellerUrl
} | ConvertTo-Json
$destino = Join-Path $raiz "frontend\public\config.json"
[IO.File]::WriteAllText($destino, $cfg, (New-Object System.Text.UTF8Encoding $false))
Write-Host "Gerado $destino"
