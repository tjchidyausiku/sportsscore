-- CreateEnum
CREATE TYPE "FlagOutcome" AS ENUM ('open', 'corrected', 'withdrawn', 'upheld', 'dismissed');

-- CreateTable
CREATE TABLE "MatchFlag" (
    "id" TEXT NOT NULL,
    "organisationId" TEXT NOT NULL,
    "fixtureId" TEXT NOT NULL,
    "opId" TEXT NOT NULL,
    "sameOpIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "bySide" "MatchSide" NOT NULL,
    "aboutId" TEXT,
    "missingType" TEXT,
    "missingPeriod" INTEGER,
    "missingClockMs" INTEGER,
    "note" TEXT,
    "raisedById" TEXT,
    "outcome" "FlagOutcome" NOT NULL DEFAULT 'open',
    "decidedById" TEXT,
    "decidedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "MatchFlag_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "MatchFlag_organisationId_idx" ON "MatchFlag"("organisationId");

-- CreateIndex
CREATE INDEX "MatchFlag_organisationId_aboutId_idx" ON "MatchFlag"("organisationId", "aboutId");

-- CreateIndex
CREATE INDEX "MatchFlag_raisedById_idx" ON "MatchFlag"("raisedById");

-- CreateIndex
CREATE INDEX "MatchFlag_decidedById_idx" ON "MatchFlag"("decidedById");

-- CreateIndex
CREATE UNIQUE INDEX "MatchFlag_organisationId_id_key" ON "MatchFlag"("organisationId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "MatchFlag_fixtureId_opId_key" ON "MatchFlag"("fixtureId", "opId");

-- AddForeignKey
ALTER TABLE "MatchFlag" ADD CONSTRAINT "MatchFlag_organisationId_fkey" FOREIGN KEY ("organisationId") REFERENCES "Organisation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MatchFlag" ADD CONSTRAINT "MatchFlag_organisationId_fixtureId_fkey" FOREIGN KEY ("organisationId", "fixtureId") REFERENCES "Fixture"("organisationId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MatchFlag" ADD CONSTRAINT "MatchFlag_organisationId_aboutId_fkey" FOREIGN KEY ("organisationId", "aboutId") REFERENCES "MatchEvent"("organisationId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MatchFlag" ADD CONSTRAINT "MatchFlag_raisedById_fkey" FOREIGN KEY ("raisedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MatchFlag" ADD CONSTRAINT "MatchFlag_decidedById_fkey" FOREIGN KEY ("decidedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- One open flag of a side about an entry. Prisma has no syntax for a partial index.
CREATE UNIQUE INDEX "MatchFlag_open_about_key" ON "MatchFlag"("aboutId", "bySide") WHERE "outcome" = 'open';
