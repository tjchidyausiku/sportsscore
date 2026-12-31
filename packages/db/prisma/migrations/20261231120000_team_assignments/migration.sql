-- AlterEnum
ALTER TYPE "Role" ADD VALUE 'TEAM_SCORER';

-- AlterTable
ALTER TABLE "Invitation" ADD COLUMN     "teamIds" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- CreateTable
CREATE TABLE "TeamAssignment" (
    "id" TEXT NOT NULL,
    "organisationId" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "TeamAssignment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "TeamAssignment_organisationId_teamId_idx" ON "TeamAssignment"("organisationId", "teamId");

-- CreateIndex
CREATE INDEX "TeamAssignment_organisationId_userId_idx" ON "TeamAssignment"("organisationId", "userId");

-- CreateIndex
CREATE INDEX "TeamAssignment_userId_idx" ON "TeamAssignment"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "TeamAssignment_teamId_userId_key" ON "TeamAssignment"("teamId", "userId");

-- AddForeignKey
ALTER TABLE "TeamAssignment" ADD CONSTRAINT "TeamAssignment_organisationId_fkey" FOREIGN KEY ("organisationId") REFERENCES "Organisation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeamAssignment" ADD CONSTRAINT "TeamAssignment_organisationId_teamId_fkey" FOREIGN KEY ("organisationId", "teamId") REFERENCES "Team"("organisationId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeamAssignment" ADD CONSTRAINT "TeamAssignment_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

