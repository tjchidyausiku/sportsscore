-- CreateEnum
CREATE TYPE "MatchSide" AS ENUM ('home', 'away');

-- CreateEnum
CREATE TYPE "SeatKind" AS ENUM ('team', 'neutral', 'covering');

-- AlterTable
ALTER TABLE "MatchState" ADD COLUMN     "twoTeam" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "MatchSeat" (
    "id" TEXT NOT NULL,
    "organisationId" TEXT NOT NULL,
    "fixtureId" TEXT NOT NULL,
    "side" "MatchSide" NOT NULL,
    "deviceId" TEXT NOT NULL,
    "userId" TEXT,
    "kind" "SeatKind" NOT NULL,
    "doneAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "MatchSeat_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "MatchSeat_organisationId_idx" ON "MatchSeat"("organisationId");

-- CreateIndex
CREATE INDEX "MatchSeat_userId_idx" ON "MatchSeat"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "MatchSeat_organisationId_id_key" ON "MatchSeat"("organisationId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "MatchSeat_fixtureId_side_key" ON "MatchSeat"("fixtureId", "side");

-- AddForeignKey
ALTER TABLE "MatchSeat" ADD CONSTRAINT "MatchSeat_organisationId_fkey" FOREIGN KEY ("organisationId") REFERENCES "Organisation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MatchSeat" ADD CONSTRAINT "MatchSeat_organisationId_fixtureId_fkey" FOREIGN KEY ("organisationId", "fixtureId") REFERENCES "Fixture"("organisationId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MatchSeat" ADD CONSTRAINT "MatchSeat_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
