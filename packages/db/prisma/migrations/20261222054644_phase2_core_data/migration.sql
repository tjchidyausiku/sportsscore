-- CreateEnum
CREATE TYPE "TeamGender" AS ENUM ('MEN', 'WOMEN', 'MIXED', 'OPEN');

-- CreateEnum
CREATE TYPE "PlayerGender" AS ENUM ('MALE', 'FEMALE', 'OTHER', 'UNDISCLOSED');

-- CreateEnum
CREATE TYPE "FixtureStatus" AS ENUM ('SCHEDULED', 'LIVE', 'COMPLETED', 'POSTPONED', 'CANCELLED', 'ABANDONED');

-- CreateEnum
CREATE TYPE "ResultSource" AS ENUM ('MANUAL', 'EVENTS');

-- CreateTable
CREATE TABLE "Venue" (
    "id" TEXT NOT NULL,
    "organisationId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "address" TEXT,
    "latitude" DECIMAL(9,6),
    "longitude" DECIMAL(9,6),
    "capacity" INTEGER,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Venue_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Team" (
    "id" TEXT NOT NULL,
    "organisationId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "shortName" VARCHAR(5),
    "sport" TEXT NOT NULL,
    "gender" "TeamGender" NOT NULL,
    "ageGroup" TEXT NOT NULL DEFAULT '',
    "homeVenueId" TEXT,
    "archivedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Team_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Player" (
    "id" TEXT NOT NULL,
    "organisationId" TEXT NOT NULL,
    "firstName" TEXT NOT NULL,
    "lastName" TEXT NOT NULL,
    "displayName" TEXT,
    "dateOfBirth" DATE,
    "gender" "PlayerGender" NOT NULL,
    "photoUrl" TEXT,
    "archivedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Player_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Competition" (
    "id" TEXT NOT NULL,
    "organisationId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "sport" TEXT NOT NULL,
    "archivedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Competition_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Season" (
    "id" TEXT NOT NULL,
    "organisationId" TEXT NOT NULL,
    "competitionId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "startsOn" DATE NOT NULL,
    "endsOn" DATE NOT NULL,
    "tableConfig" JSONB,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Season_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Division" (
    "id" TEXT NOT NULL,
    "organisationId" TEXT NOT NULL,
    "seasonId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "resultsVersion" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Division_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DivisionEntry" (
    "id" TEXT NOT NULL,
    "organisationId" TEXT NOT NULL,
    "divisionId" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "DivisionEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SquadMember" (
    "id" TEXT NOT NULL,
    "organisationId" TEXT NOT NULL,
    "seasonId" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "playerId" TEXT NOT NULL,
    "shirtNumber" INTEGER,
    "position" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "SquadMember_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Fixture" (
    "id" TEXT NOT NULL,
    "organisationId" TEXT NOT NULL,
    "divisionId" TEXT NOT NULL,
    "round" INTEGER NOT NULL,
    "homeTeamId" TEXT NOT NULL,
    "awayTeamId" TEXT NOT NULL,
    "venueId" TEXT,
    "kickoffAt" TIMESTAMPTZ(3) NOT NULL,
    "status" "FixtureStatus" NOT NULL DEFAULT 'SCHEDULED',
    "homeResult" JSONB,
    "awayResult" JSONB,
    "resultSource" "ResultSource",
    "resultEnteredAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Fixture_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LineupEntry" (
    "id" TEXT NOT NULL,
    "organisationId" TEXT NOT NULL,
    "fixtureId" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "playerId" TEXT NOT NULL,
    "starter" BOOLEAN NOT NULL,
    "shirtNumber" INTEGER,
    "position" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "LineupEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MatchEvent" (
    "id" TEXT NOT NULL,
    "organisationId" TEXT NOT NULL,
    "fixtureId" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "type" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "playerId" TEXT,
    "secondaryPlayerId" TEXT,
    "clockMs" INTEGER NOT NULL,
    "data" JSONB NOT NULL DEFAULT '{}',
    "voidedAt" TIMESTAMPTZ(3),
    "createdById" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "MatchEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PlayerMatchStat" (
    "id" TEXT NOT NULL,
    "organisationId" TEXT NOT NULL,
    "fixtureId" TEXT NOT NULL,
    "playerId" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "position" TEXT,
    "minutesPlayed" INTEGER NOT NULL,
    "stats" JSONB NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "PlayerMatchStat_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StandingsSnapshot" (
    "id" TEXT NOT NULL,
    "organisationId" TEXT NOT NULL,
    "divisionId" TEXT NOT NULL,
    "sourceVersion" INTEGER NOT NULL,
    "tables" JSONB NOT NULL,
    "computedAt" TIMESTAMPTZ(3) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "StandingsSnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StandingAdjustment" (
    "id" TEXT NOT NULL,
    "organisationId" TEXT NOT NULL,
    "divisionId" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "column" TEXT NOT NULL,
    "delta" INTEGER NOT NULL,
    "reason" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "StandingAdjustment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Venue_organisationId_idx" ON "Venue"("organisationId");

-- CreateIndex
CREATE UNIQUE INDEX "Venue_organisationId_id_key" ON "Venue"("organisationId", "id");

-- CreateIndex
CREATE INDEX "Team_organisationId_idx" ON "Team"("organisationId");

-- CreateIndex
CREATE UNIQUE INDEX "Team_organisationId_id_key" ON "Team"("organisationId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "Team_organisationId_name_sport_gender_ageGroup_key" ON "Team"("organisationId", "name", "sport", "gender", "ageGroup");

-- CreateIndex
CREATE INDEX "Player_organisationId_idx" ON "Player"("organisationId");

-- CreateIndex
CREATE INDEX "Player_organisationId_lastName_idx" ON "Player"("organisationId", "lastName");

-- CreateIndex
CREATE UNIQUE INDEX "Player_organisationId_id_key" ON "Player"("organisationId", "id");

-- CreateIndex
CREATE INDEX "Competition_organisationId_idx" ON "Competition"("organisationId");

-- CreateIndex
CREATE UNIQUE INDEX "Competition_organisationId_id_key" ON "Competition"("organisationId", "id");

-- CreateIndex
CREATE INDEX "Season_organisationId_idx" ON "Season"("organisationId");

-- CreateIndex
CREATE UNIQUE INDEX "Season_organisationId_id_key" ON "Season"("organisationId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "Season_competitionId_name_key" ON "Season"("competitionId", "name");

-- CreateIndex
CREATE INDEX "Division_organisationId_idx" ON "Division"("organisationId");

-- CreateIndex
CREATE UNIQUE INDEX "Division_organisationId_id_key" ON "Division"("organisationId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "Division_seasonId_name_key" ON "Division"("seasonId", "name");

-- CreateIndex
CREATE INDEX "DivisionEntry_organisationId_idx" ON "DivisionEntry"("organisationId");

-- CreateIndex
CREATE UNIQUE INDEX "DivisionEntry_organisationId_id_key" ON "DivisionEntry"("organisationId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "DivisionEntry_divisionId_teamId_key" ON "DivisionEntry"("divisionId", "teamId");

-- CreateIndex
CREATE INDEX "SquadMember_organisationId_idx" ON "SquadMember"("organisationId");

-- CreateIndex
CREATE UNIQUE INDEX "SquadMember_organisationId_id_key" ON "SquadMember"("organisationId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "SquadMember_seasonId_teamId_playerId_key" ON "SquadMember"("seasonId", "teamId", "playerId");

-- CreateIndex
CREATE INDEX "Fixture_organisationId_idx" ON "Fixture"("organisationId");

-- CreateIndex
CREATE INDEX "Fixture_organisationId_divisionId_round_idx" ON "Fixture"("organisationId", "divisionId", "round");

-- CreateIndex
CREATE INDEX "Fixture_organisationId_kickoffAt_idx" ON "Fixture"("organisationId", "kickoffAt");

-- CreateIndex
CREATE UNIQUE INDEX "Fixture_organisationId_id_key" ON "Fixture"("organisationId", "id");

-- CreateIndex
CREATE INDEX "LineupEntry_organisationId_idx" ON "LineupEntry"("organisationId");

-- CreateIndex
CREATE UNIQUE INDEX "LineupEntry_organisationId_id_key" ON "LineupEntry"("organisationId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "LineupEntry_fixtureId_playerId_key" ON "LineupEntry"("fixtureId", "playerId");

-- CreateIndex
CREATE INDEX "MatchEvent_organisationId_idx" ON "MatchEvent"("organisationId");

-- CreateIndex
CREATE UNIQUE INDEX "MatchEvent_organisationId_id_key" ON "MatchEvent"("organisationId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "MatchEvent_fixtureId_seq_key" ON "MatchEvent"("fixtureId", "seq");

-- CreateIndex
CREATE INDEX "PlayerMatchStat_organisationId_idx" ON "PlayerMatchStat"("organisationId");

-- CreateIndex
CREATE UNIQUE INDEX "PlayerMatchStat_organisationId_id_key" ON "PlayerMatchStat"("organisationId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "PlayerMatchStat_fixtureId_playerId_key" ON "PlayerMatchStat"("fixtureId", "playerId");

-- CreateIndex
CREATE INDEX "StandingsSnapshot_organisationId_idx" ON "StandingsSnapshot"("organisationId");

-- CreateIndex
CREATE UNIQUE INDEX "StandingsSnapshot_organisationId_id_key" ON "StandingsSnapshot"("organisationId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "StandingsSnapshot_divisionId_key" ON "StandingsSnapshot"("divisionId");

-- CreateIndex
CREATE UNIQUE INDEX "StandingsSnapshot_organisationId_divisionId_key" ON "StandingsSnapshot"("organisationId", "divisionId");

-- CreateIndex
CREATE INDEX "StandingAdjustment_organisationId_idx" ON "StandingAdjustment"("organisationId");

-- CreateIndex
CREATE UNIQUE INDEX "StandingAdjustment_organisationId_id_key" ON "StandingAdjustment"("organisationId", "id");

-- AddForeignKey
ALTER TABLE "Venue" ADD CONSTRAINT "Venue_organisationId_fkey" FOREIGN KEY ("organisationId") REFERENCES "Organisation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Team" ADD CONSTRAINT "Team_organisationId_fkey" FOREIGN KEY ("organisationId") REFERENCES "Organisation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Team" ADD CONSTRAINT "Team_organisationId_homeVenueId_fkey" FOREIGN KEY ("organisationId", "homeVenueId") REFERENCES "Venue"("organisationId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Player" ADD CONSTRAINT "Player_organisationId_fkey" FOREIGN KEY ("organisationId") REFERENCES "Organisation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Competition" ADD CONSTRAINT "Competition_organisationId_fkey" FOREIGN KEY ("organisationId") REFERENCES "Organisation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Season" ADD CONSTRAINT "Season_organisationId_fkey" FOREIGN KEY ("organisationId") REFERENCES "Organisation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Season" ADD CONSTRAINT "Season_organisationId_competitionId_fkey" FOREIGN KEY ("organisationId", "competitionId") REFERENCES "Competition"("organisationId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Division" ADD CONSTRAINT "Division_organisationId_fkey" FOREIGN KEY ("organisationId") REFERENCES "Organisation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Division" ADD CONSTRAINT "Division_organisationId_seasonId_fkey" FOREIGN KEY ("organisationId", "seasonId") REFERENCES "Season"("organisationId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DivisionEntry" ADD CONSTRAINT "DivisionEntry_organisationId_fkey" FOREIGN KEY ("organisationId") REFERENCES "Organisation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DivisionEntry" ADD CONSTRAINT "DivisionEntry_organisationId_divisionId_fkey" FOREIGN KEY ("organisationId", "divisionId") REFERENCES "Division"("organisationId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DivisionEntry" ADD CONSTRAINT "DivisionEntry_organisationId_teamId_fkey" FOREIGN KEY ("organisationId", "teamId") REFERENCES "Team"("organisationId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SquadMember" ADD CONSTRAINT "SquadMember_organisationId_fkey" FOREIGN KEY ("organisationId") REFERENCES "Organisation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SquadMember" ADD CONSTRAINT "SquadMember_organisationId_seasonId_fkey" FOREIGN KEY ("organisationId", "seasonId") REFERENCES "Season"("organisationId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SquadMember" ADD CONSTRAINT "SquadMember_organisationId_teamId_fkey" FOREIGN KEY ("organisationId", "teamId") REFERENCES "Team"("organisationId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SquadMember" ADD CONSTRAINT "SquadMember_organisationId_playerId_fkey" FOREIGN KEY ("organisationId", "playerId") REFERENCES "Player"("organisationId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Fixture" ADD CONSTRAINT "Fixture_organisationId_fkey" FOREIGN KEY ("organisationId") REFERENCES "Organisation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Fixture" ADD CONSTRAINT "Fixture_organisationId_divisionId_fkey" FOREIGN KEY ("organisationId", "divisionId") REFERENCES "Division"("organisationId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Fixture" ADD CONSTRAINT "Fixture_organisationId_homeTeamId_fkey" FOREIGN KEY ("organisationId", "homeTeamId") REFERENCES "Team"("organisationId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Fixture" ADD CONSTRAINT "Fixture_organisationId_awayTeamId_fkey" FOREIGN KEY ("organisationId", "awayTeamId") REFERENCES "Team"("organisationId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Fixture" ADD CONSTRAINT "Fixture_organisationId_venueId_fkey" FOREIGN KEY ("organisationId", "venueId") REFERENCES "Venue"("organisationId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LineupEntry" ADD CONSTRAINT "LineupEntry_organisationId_fkey" FOREIGN KEY ("organisationId") REFERENCES "Organisation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LineupEntry" ADD CONSTRAINT "LineupEntry_organisationId_fixtureId_fkey" FOREIGN KEY ("organisationId", "fixtureId") REFERENCES "Fixture"("organisationId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LineupEntry" ADD CONSTRAINT "LineupEntry_organisationId_teamId_fkey" FOREIGN KEY ("organisationId", "teamId") REFERENCES "Team"("organisationId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LineupEntry" ADD CONSTRAINT "LineupEntry_organisationId_playerId_fkey" FOREIGN KEY ("organisationId", "playerId") REFERENCES "Player"("organisationId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MatchEvent" ADD CONSTRAINT "MatchEvent_organisationId_fkey" FOREIGN KEY ("organisationId") REFERENCES "Organisation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MatchEvent" ADD CONSTRAINT "MatchEvent_organisationId_fixtureId_fkey" FOREIGN KEY ("organisationId", "fixtureId") REFERENCES "Fixture"("organisationId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MatchEvent" ADD CONSTRAINT "MatchEvent_organisationId_teamId_fkey" FOREIGN KEY ("organisationId", "teamId") REFERENCES "Team"("organisationId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MatchEvent" ADD CONSTRAINT "MatchEvent_organisationId_playerId_fkey" FOREIGN KEY ("organisationId", "playerId") REFERENCES "Player"("organisationId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MatchEvent" ADD CONSTRAINT "MatchEvent_organisationId_secondaryPlayerId_fkey" FOREIGN KEY ("organisationId", "secondaryPlayerId") REFERENCES "Player"("organisationId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlayerMatchStat" ADD CONSTRAINT "PlayerMatchStat_organisationId_fkey" FOREIGN KEY ("organisationId") REFERENCES "Organisation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlayerMatchStat" ADD CONSTRAINT "PlayerMatchStat_organisationId_fixtureId_fkey" FOREIGN KEY ("organisationId", "fixtureId") REFERENCES "Fixture"("organisationId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlayerMatchStat" ADD CONSTRAINT "PlayerMatchStat_organisationId_playerId_fkey" FOREIGN KEY ("organisationId", "playerId") REFERENCES "Player"("organisationId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlayerMatchStat" ADD CONSTRAINT "PlayerMatchStat_organisationId_teamId_fkey" FOREIGN KEY ("organisationId", "teamId") REFERENCES "Team"("organisationId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StandingsSnapshot" ADD CONSTRAINT "StandingsSnapshot_organisationId_fkey" FOREIGN KEY ("organisationId") REFERENCES "Organisation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StandingsSnapshot" ADD CONSTRAINT "StandingsSnapshot_organisationId_divisionId_fkey" FOREIGN KEY ("organisationId", "divisionId") REFERENCES "Division"("organisationId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StandingAdjustment" ADD CONSTRAINT "StandingAdjustment_organisationId_fkey" FOREIGN KEY ("organisationId") REFERENCES "Organisation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StandingAdjustment" ADD CONSTRAINT "StandingAdjustment_organisationId_divisionId_fkey" FOREIGN KEY ("organisationId", "divisionId") REFERENCES "Division"("organisationId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StandingAdjustment" ADD CONSTRAINT "StandingAdjustment_organisationId_teamId_fkey" FOREIGN KEY ("organisationId", "teamId") REFERENCES "Team"("organisationId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- A fixture needs two different teams.
ALTER TABLE "Fixture" ADD CONSTRAINT "fixture_distinct_teams" CHECK ("homeTeamId" <> "awayTeamId");
