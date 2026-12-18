# Backend reserva no Railway + sincronização do banco

Cloudflare (Worker + Durable Object SQLite) é o backend principal. O Railway
roda o mesmo código Node/Express como **reserva**, com uma cópia do banco
sincronizada periodicamente. Se o principal cair (ex.: cota do plano grátis),
a reserva assume com os dados da última sincronização.

## Como a sincronização funciona

- `GET /api/internal/backup` — exporta o banco inteiro no formato
  `ruavo-sqlite-v1` (JSON, tabelas pai -> filho, blobs em base64, teto 24 MB).
  O cache de fotos de lugares (`place_photo_cache`) vai vazio: ele se refaz
  sozinho. As fotos enviadas pelos viajantes vão inteiras, então o tamanho
  cresce com elas; o sync avisa no Actions a partir de 80% do teto e, se
  passar, falha com HTTP 413 dizendo que o formato precisa mudar.
- `POST /api/internal/restore` — substitui todo o conteúdo do banco pelo
  backup, numa transação só (ou entra tudo, ou nada muda).
- `GET /api/internal/backup/status` — última restauração e contagem de lugares.
- A chave é conferida antes de o servidor ler o corpo do restore, então
  ninguém sem ela consegue fazer o servidor processar um JSON grande.
- As três rotas exigem o cabeçalho `X-Ruavo-Backup-Key` com o segredo
  `RUAVO_BACKUP_SECRET` (mínimo 32 caracteres), configurado **igual nos dois
  backends**. Sem o segredo, respondem 503 e nada é exportado/restaurado.
- `scripts/sync-backup.mjs` baixa do principal e restaura na reserva.
- `.github/workflows/backup-sync.yml` roda isso a cada 6 horas (e manualmente
  em Actions), usando os secrets `RUAVO_BACKUP_SOURCE_URL`,
  `RUAVO_BACKUP_TARGET_URL` e `RUAVO_BACKUP_SECRET`. Sem os secrets, o job
  pula sem erro.

A sincronização é de **mão única** (principal -> reserva). Escrita feita na
reserva durante um failover (cadastro, alerta, comboio) não volta sozinha:
antes de devolver o tráfego ao principal, exporte da reserva e restaure no
principal — ou aceite perder essas escritas. Nunca deixe os dois recebendo
escrita ao mesmo tempo por muito tempo: os bancos divergem.

## Subir a reserva no Railway

1. Novo serviço no Railway a partir deste repositório (o `railway.json` +
   `Dockerfile` já configuram build e healthcheck em `/api/health`).
2. **Volume persistente** montado em `/app/data` (o banco fica em
   `DATABASE_PATH=/app/data/roteiro.sqlite`). Sem volume, cada deploy zera a
   reserva até a próxima sincronização.
3. Variáveis (nomes; valores são os mesmos do Cloudflare quando aplicável):
   `RUAVO_BACKUP_SECRET`, `WEB_PROXY_SECRET`, `PUBLIC_APP_URL`,
   `PUBLIC_ADMIN_URL`, `GOOGLE_CLIENT_ID`, `TOMTOM_TRAFFIC_API_KEY`,
   `RESEND_API_KEY`, `RDV_FEEDBACK_EMAIL_FROM`, `RDV_FEEDBACK_EMAIL_TO`,
   `RDV_PLACE_SUGGESTION_EMAIL_TO`, `TRUST_PROXY_HOPS=1`.
   Não configure `RDV_BOOTSTRAP_ADMIN_*` na reserva: a conta admin vem no
   backup. Radares: deixe `PARDAL_ENABLED=0` e `OFFICIAL_RADARS_ENABLED=0`
   na reserva para não duplicar a sincronização de radares (os dados vêm no
   backup); ligue só se ela virar principal por muito tempo.
4. Gere o domínio público do serviço e confira `GET /api/health`.
5. Configure o segredo também no Worker (`RUAVO_BACKUP_SECRET`) e os três
   secrets do GitHub Actions; rode o workflow manualmente uma vez e confira
   `/api/internal/backup/status` na reserva.

## Failover (troca automática) — etapa seguinte, ainda não implementada

Hoje app e admin apontam para um backend só:

- App Android: origem embutida no build (`RDV_API_URL`, padrão
  `https://ruavo-api.dmsdiego2013.workers.dev`); as chamadas passam pelo
  plugin nativo `TravelNative.request` e por `src/services/fuelApi.ts` (web).
- Admin (roteiroadmin): o `_worker.js` repassa para `RDV_BACKEND_ORIGIN`.

Plano: tentar o principal e, em erro de rede/5xx, repetir na reserva —
**só para leitura (GET) automaticamente**. Escrita (POST/PUT/PATCH/DELETE)
que falhou no meio pode ter gravado no principal; repetir na reserva
duplicaria. Para escrita, o failover seguro é trocar o backend inteiro
quando o principal estiver fora (healthcheck), não por requisição.
