-- CreateEnum
CREATE TYPE "Verification" AS ENUM ('provisional', 'confirmed', 'league', 'onePhone');

-- CreateEnum
CREATE TYPE "SignOffMethod" AS ENUM ('account', 'typed', 'league');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "SignOffRole" ADD VALUE 'HOME_TEAM';
ALTER TYPE "SignOffRole" ADD VALUE 'AWAY_TEAM';
ALTER TYPE "SignOffRole" ADD VALUE 'LEAGUE';

-- AlterTable
ALTER TABLE "Fixture" ADD COLUMN     "verification" "Verification";

-- AlterTable
ALTER TABLE "MatchSignOff" ADD COLUMN     "method" "SignOffMethod" NOT NULL DEFAULT 'typed',
ADD COLUMN     "reason" TEXT,
ADD COLUMN     "recordHash" TEXT,
ADD COLUMN     "userId" TEXT;

-- AlterTable
ALTER TABLE "MatchState" ADD COLUMN     "resultProblem" TEXT,
ADD COLUMN     "resultStale" BOOLEAN NOT NULL DEFAULT false;

-- CreateIndex
CREATE INDEX "Fixture_organisationId_verification_kickoffAt_idx" ON "Fixture"("organisationId", "verification", "kickoffAt");

-- AddForeignKey
ALTER TABLE "MatchSignOff" ADD CONSTRAINT "MatchSignOff_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Finished matches of two teams wait for their signatures.
UPDATE "Fixture" f SET "verification" = 'provisional'
FROM "MatchState" s
WHERE s."organisationId" = f."organisationId" AND s."fixtureId" = f."id" AND s."twoTeam"
  AND f."status" = 'COMPLETED' AND f."resultSource" = 'EVENTS';

-- Their entries may have changed since the result was made: it is made again when somebody
-- opens the match.
UPDATE "MatchState" s SET "resultStale" = true
FROM "Fixture" f
WHERE f."organisationId" = s."organisationId" AND f."id" = s."fixtureId"
  AND f."verification" = 'provisional';

-- One phone, with typed names.
UPDATE "Fixture" f SET "verification" = 'onePhone'
WHERE f."verification" IS NULL AND f."status" = 'COMPLETED' AND f."resultSource" = 'EVENTS'
  AND EXISTS (
    SELECT 1 FROM "MatchSignOff" o
    WHERE o."organisationId" = f."organisationId" AND o."fixtureId" = f."id"
  );
