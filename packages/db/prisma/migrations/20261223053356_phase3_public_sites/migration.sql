-- AlterTable
ALTER TABLE "Player" ADD COLUMN     "hiddenFromPublic" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "Team" ADD COLUMN     "logoUrl" TEXT;

-- CreateTable
CREATE TABLE "SiteSettings" (
    "id" TEXT NOT NULL,
    "organisationId" TEXT NOT NULL,
    "publishedAt" TIMESTAMPTZ(3),
    "showPlayers" BOOLEAN NOT NULL DEFAULT false,
    "tagline" TEXT,
    "about" TEXT,
    "contactEmail" TEXT,
    "contactPhone" TEXT,
    "facebookUrl" TEXT,
    "instagramUrl" TEXT,
    "xUrl" TEXT,
    "youtubeUrl" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "SiteSettings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NewsPost" (
    "id" TEXT NOT NULL,
    "organisationId" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "publishedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "NewsPost_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "SiteSettings_organisationId_key" ON "SiteSettings"("organisationId");

-- CreateIndex
CREATE UNIQUE INDEX "SiteSettings_organisationId_id_key" ON "SiteSettings"("organisationId", "id");

-- CreateIndex
CREATE INDEX "NewsPost_organisationId_publishedAt_idx" ON "NewsPost"("organisationId", "publishedAt");

-- CreateIndex
CREATE UNIQUE INDEX "NewsPost_organisationId_id_key" ON "NewsPost"("organisationId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "NewsPost_organisationId_slug_key" ON "NewsPost"("organisationId", "slug");

-- AddForeignKey
ALTER TABLE "SiteSettings" ADD CONSTRAINT "SiteSettings_organisationId_fkey" FOREIGN KEY ("organisationId") REFERENCES "Organisation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NewsPost" ADD CONSTRAINT "NewsPost_organisationId_fkey" FOREIGN KEY ("organisationId") REFERENCES "Organisation"("id") ON DELETE CASCADE ON UPDATE CASCADE;
