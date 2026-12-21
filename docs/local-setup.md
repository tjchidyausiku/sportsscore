# Local development setup (macOS, Homebrew)

Docker is optional. The default local setup uses Homebrew services:

```bash
brew install postgresql@16 redis mailpit
brew services start postgresql@16 redis mailpit
```

PostgreSQL runs on **port 5433** (5432 is taken by a separate PostgreSQL 18 install on this machine).
Set `port = 5433` in `/opt/homebrew/var/postgresql@16/postgresql.conf`, restart, then:

```bash
PGPORT=5433 psql -h localhost -d postgres -c "CREATE ROLE sportsscore LOGIN PASSWORD 'sportsscore' CREATEDB"
PGPORT=5433 createdb -h localhost -O sportsscore sportsscore
PGPORT=5433 createdb -h localhost -O sportsscore sportsscore_test
cp .env.example .env
```

Redis: 6379. Mailpit: SMTP 1025, UI http://localhost:8025.
MinIO (S3) is not needed until file uploads arrive; `docker-compose.yml` remains for Docker users (Postgres mapped to host 5433).
