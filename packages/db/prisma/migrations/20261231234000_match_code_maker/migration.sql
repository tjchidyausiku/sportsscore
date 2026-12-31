-- AlterTable
ALTER TABLE "MatchJoinCode" ADD COLUMN     "createdById" TEXT;

-- CreateIndex
CREATE INDEX "MatchJoinCode_createdById_idx" ON "MatchJoinCode"("createdById");

-- AddForeignKey
ALTER TABLE "MatchJoinCode" ADD CONSTRAINT "MatchJoinCode_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

