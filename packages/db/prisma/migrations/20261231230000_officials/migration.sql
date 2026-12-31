-- CreateEnum
CREATE TYPE "OfficialRole" AS ENUM ('REFEREE', 'ASSISTANT_1', 'ASSISTANT_2', 'FOURTH');

-- AlterTable
ALTER TABLE "Competition" ADD COLUMN     "refereeMustSign" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "Fixture" ADD COLUMN     "refereeMustSign" BOOLEAN;

-- AlterTable
ALTER TABLE "MatchSignOff" ADD COLUMN     "appointedName" TEXT,
ADD COLUMN     "deviceId" TEXT,
ADD COLUMN     "side" "MatchSide";

-- CreateTable
CREATE TABLE "Official" (
    "id" TEXT NOT NULL,
    "organisationId" TEXT NOT NULL,
    "fullName" TEXT NOT NULL,
    "phone" TEXT,
    "email" TEXT,
    "archivedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Official_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MatchOfficial" (
    "id" TEXT NOT NULL,
    "organisationId" TEXT NOT NULL,
    "fixtureId" TEXT NOT NULL,
    "officialId" TEXT NOT NULL,
    "role" "OfficialRole" NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "MatchOfficial_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Official_organisationId_fullName_idx" ON "Official"("organisationId", "fullName");

-- CreateIndex
CREATE UNIQUE INDEX "Official_organisationId_id_key" ON "Official"("organisationId", "id");

-- CreateIndex
CREATE INDEX "MatchOfficial_organisationId_officialId_idx" ON "MatchOfficial"("organisationId", "officialId");

-- CreateIndex
CREATE UNIQUE INDEX "MatchOfficial_organisationId_id_key" ON "MatchOfficial"("organisationId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "MatchOfficial_fixtureId_role_key" ON "MatchOfficial"("fixtureId", "role");

-- CreateIndex
CREATE UNIQUE INDEX "MatchOfficial_fixtureId_officialId_key" ON "MatchOfficial"("fixtureId", "officialId");

-- AddForeignKey
ALTER TABLE "Official" ADD CONSTRAINT "Official_organisationId_fkey" FOREIGN KEY ("organisationId") REFERENCES "Organisation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MatchOfficial" ADD CONSTRAINT "MatchOfficial_organisationId_fkey" FOREIGN KEY ("organisationId") REFERENCES "Organisation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MatchOfficial" ADD CONSTRAINT "MatchOfficial_organisationId_fixtureId_fkey" FOREIGN KEY ("organisationId", "fixtureId") REFERENCES "Fixture"("organisationId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MatchOfficial" ADD CONSTRAINT "MatchOfficial_organisationId_officialId_fkey" FOREIGN KEY ("organisationId", "officialId") REFERENCES "Official"("organisationId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- Matches that have their result are not waiting for a referee, whatever a competition is set to
-- from now on.
UPDATE "Fixture" SET "refereeMustSign" = false
WHERE "status" = 'COMPLETED' OR "resultSource" IS NOT NULL;
