-- CreateTable
CREATE TABLE "MatchJoinCode" (
    "id" TEXT NOT NULL,
    "organisationId" TEXT NOT NULL,
    "fixtureId" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "MatchJoinCode_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MatchGrant" (
    "id" TEXT NOT NULL,
    "organisationId" TEXT NOT NULL,
    "fixtureId" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "MatchGrant_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "MatchJoinCode_codeHash_key" ON "MatchJoinCode"("codeHash");

-- CreateIndex
CREATE INDEX "MatchJoinCode_organisationId_teamId_idx" ON "MatchJoinCode"("organisationId", "teamId");

-- CreateIndex
CREATE UNIQUE INDEX "MatchJoinCode_organisationId_id_key" ON "MatchJoinCode"("organisationId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "MatchJoinCode_fixtureId_teamId_key" ON "MatchJoinCode"("fixtureId", "teamId");

-- CreateIndex
CREATE INDEX "MatchGrant_organisationId_teamId_idx" ON "MatchGrant"("organisationId", "teamId");

-- CreateIndex
CREATE INDEX "MatchGrant_userId_idx" ON "MatchGrant"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "MatchGrant_organisationId_id_key" ON "MatchGrant"("organisationId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "MatchGrant_fixtureId_userId_key" ON "MatchGrant"("fixtureId", "userId");

-- AddForeignKey
ALTER TABLE "MatchJoinCode" ADD CONSTRAINT "MatchJoinCode_organisationId_fkey" FOREIGN KEY ("organisationId") REFERENCES "Organisation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MatchJoinCode" ADD CONSTRAINT "MatchJoinCode_organisationId_fixtureId_fkey" FOREIGN KEY ("organisationId", "fixtureId") REFERENCES "Fixture"("organisationId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MatchJoinCode" ADD CONSTRAINT "MatchJoinCode_organisationId_teamId_fkey" FOREIGN KEY ("organisationId", "teamId") REFERENCES "Team"("organisationId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MatchGrant" ADD CONSTRAINT "MatchGrant_organisationId_fkey" FOREIGN KEY ("organisationId") REFERENCES "Organisation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MatchGrant" ADD CONSTRAINT "MatchGrant_organisationId_fixtureId_fkey" FOREIGN KEY ("organisationId", "fixtureId") REFERENCES "Fixture"("organisationId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MatchGrant" ADD CONSTRAINT "MatchGrant_organisationId_teamId_fkey" FOREIGN KEY ("organisationId", "teamId") REFERENCES "Team"("organisationId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MatchGrant" ADD CONSTRAINT "MatchGrant_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

