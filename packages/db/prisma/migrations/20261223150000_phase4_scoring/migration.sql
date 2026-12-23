-- CreateEnum
CREATE TYPE "SignOffRole" AS ENUM ('HOME_CAPTAIN', 'AWAY_CAPTAIN', 'REFEREE');

-- AlterTable
ALTER TABLE "MatchEvent" ADD COLUMN     "clientId" TEXT,
ADD COLUMN     "period" INTEGER,
ADD COLUMN     "position" TEXT;

-- CreateTable
CREATE TABLE "MatchState" (
    "id" TEXT NOT NULL,
    "organisationId" TEXT NOT NULL,
    "fixtureId" TEXT NOT NULL,
    "period" INTEGER NOT NULL DEFAULT 0,
    "running" BOOLEAN NOT NULL DEFAULT false,
    "periodEnded" BOOLEAN NOT NULL DEFAULT false,
    "elapsedMs" INTEGER NOT NULL DEFAULT 0,
    "anchorAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "homeScore" INTEGER NOT NULL DEFAULT 0,
    "awayScore" INTEGER NOT NULL DEFAULT 0,
    "revision" INTEGER NOT NULL DEFAULT 0,
    "deviceId" TEXT,
    "scorerUserId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "MatchState_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ScoringOp" (
    "id" TEXT NOT NULL,
    "organisationId" TEXT NOT NULL,
    "fixtureId" TEXT NOT NULL,
    "opId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "errorKey" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ScoringOp_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MatchSignOff" (
    "id" TEXT NOT NULL,
    "organisationId" TEXT NOT NULL,
    "fixtureId" TEXT NOT NULL,
    "role" "SignOffRole" NOT NULL,
    "name" TEXT NOT NULL,
    "signedAt" TIMESTAMPTZ(3) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "MatchSignOff_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "MatchState_fixtureId_key" ON "MatchState"("fixtureId");

-- CreateIndex
CREATE UNIQUE INDEX "MatchState_organisationId_id_key" ON "MatchState"("organisationId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "MatchState_organisationId_fixtureId_key" ON "MatchState"("organisationId", "fixtureId");

-- CreateIndex
CREATE INDEX "ScoringOp_organisationId_idx" ON "ScoringOp"("organisationId");

-- CreateIndex
CREATE UNIQUE INDEX "ScoringOp_organisationId_id_key" ON "ScoringOp"("organisationId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ScoringOp_fixtureId_opId_key" ON "ScoringOp"("fixtureId", "opId");

-- CreateIndex
CREATE INDEX "MatchSignOff_organisationId_idx" ON "MatchSignOff"("organisationId");

-- CreateIndex
CREATE UNIQUE INDEX "MatchSignOff_organisationId_id_key" ON "MatchSignOff"("organisationId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "MatchSignOff_fixtureId_role_key" ON "MatchSignOff"("fixtureId", "role");

-- CreateIndex
CREATE UNIQUE INDEX "MatchEvent_fixtureId_clientId_key" ON "MatchEvent"("fixtureId", "clientId");

-- AddForeignKey
ALTER TABLE "MatchState" ADD CONSTRAINT "MatchState_organisationId_fkey" FOREIGN KEY ("organisationId") REFERENCES "Organisation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MatchState" ADD CONSTRAINT "MatchState_organisationId_fixtureId_fkey" FOREIGN KEY ("organisationId", "fixtureId") REFERENCES "Fixture"("organisationId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ScoringOp" ADD CONSTRAINT "ScoringOp_organisationId_fkey" FOREIGN KEY ("organisationId") REFERENCES "Organisation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ScoringOp" ADD CONSTRAINT "ScoringOp_organisationId_fixtureId_fkey" FOREIGN KEY ("organisationId", "fixtureId") REFERENCES "Fixture"("organisationId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MatchSignOff" ADD CONSTRAINT "MatchSignOff_organisationId_fkey" FOREIGN KEY ("organisationId") REFERENCES "Organisation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MatchSignOff" ADD CONSTRAINT "MatchSignOff_organisationId_fixtureId_fkey" FOREIGN KEY ("organisationId", "fixtureId") REFERENCES "Fixture"("organisationId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

