# 🎤 Karaokê Web 🎹

Karaokê que roda no seu computador, feito em Python com Flask. Ele baixa o áudio de um vídeo do YouTube, separa a voz principal e permite cantar com o instrumental e os vocais de apoio.

> Projeto criado com ajuda de IA, apenas para diversão.

## Funcionalidades

- Busca por nome ou link do YouTube
- Separação em três faixas: instrumental, vocais de apoio e voz principal, com volumes independentes
- Letras sincronizadas buscadas no [LRCLIB](https://lrclib.net), com ajuste de sincronia
- Entrada pelo celular por QR Code
- Fila de músicas (até 30, com limite de 3 por aparelho convidado)
- Aba **Tocando agora**: o som sai do PC, e os celulares acompanham a letra e o tempo da música
- Letras maiores na tela do celular
- Exclusão de músicas da biblioteca, no PC e no celular, com confirmação

Músicas pedidas pela fila podem ter até 10 minutos.

## Requisitos

- Windows (os comandos abaixo são para PowerShell)
- Python 3.13
- [FFmpeg](https://ffmpeg.org/download.html) instalado e disponível no `PATH`
- Conexão com a internet para buscar músicas e letras

## Instalação

```powershell
git clone https://github.com/joaovttr00/karaoke-web.git
cd karaoke-web
py -3.13 -m venv .venv
.\.venv\Scripts\python.exe -m pip install flask yt-dlp qrcode "audio-separator[cpu]==0.49.0"
```

## Como usar

```powershell
.\.venv\Scripts\python.exe app.py
```

1. No PC, abra `http://127.0.0.1:5000`.
2. Para usar o celular, conecte-o à mesma rede Wi-Fi.
3. Abra **Entrar na sessão** no PC e leia o QR Code com o celular.

Deixe o terminal aberto enquanto usa o karaokê. Para encerrar, aperte `Ctrl+C`.

Os modelos de separação ficam em `karaoke/modelos`, dentro da pasta do seu usuário. O primeiro processamento pode demorar mais por causa do download deles. A separação usa o processador, então o tempo varia conforme o computador.

Se o celular não conectar, confira se o Firewall do Windows está permitindo o Python em redes privadas.

## Estrutura

```
karaoke-web/
├── app.py                # servidor
├── templates/index.html  # tela do PC e do celular
└── static/
    ├── app.js            # busca, fila, letras e player
    └── style.css         # aparência
```

As músicas processadas são salvas na pasta `biblioteca/`, que não é enviada ao GitHub.

## ⚠️ Segurança

- Use somente em uma **rede de confiança**.
- Quem acessar o karaokê pela rede pode **apagar qualquer música**, sem senha, e a exclusão não pode ser desfeita.
- O app usa o servidor de desenvolvimento do Flask. **Não o exponha à internet.**

## Direitos autorais

Este repositório não inclui músicas nem letras. Os Termos de Serviço do YouTube restringem o download de conteúdo. Antes de usar, confira esses termos e se você tem permissão para baixar e usar cada música. Os direitos das músicas e letras pertencem aos seus titulares. As bibliotecas e os modelos usados têm suas próprias licenças.
