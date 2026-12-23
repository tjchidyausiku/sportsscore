-- CreateIndex
CREATE INDEX "DivisionEntry_organisationId_teamId_idx" ON "DivisionEntry"("organisationId", "teamId");

-- CreateIndex
CREATE INDEX "Fixture_organisationId_homeTeamId_idx" ON "Fixture"("organisationId", "homeTeamId");

-- CreateIndex
CREATE INDEX "Fixture_organisationId_awayTeamId_idx" ON "Fixture"("organisationId", "awayTeamId");

-- CreateIndex
CREATE INDEX "Fixture_organisationId_venueId_idx" ON "Fixture"("organisationId", "venueId");

-- CreateIndex
CREATE INDEX "LineupEntry_organisationId_playerId_idx" ON "LineupEntry"("organisationId", "playerId");

-- CreateIndex
CREATE INDEX "LineupEntry_organisationId_teamId_idx" ON "LineupEntry"("organisationId", "teamId");

-- CreateIndex
CREATE INDEX "MatchEvent_organisationId_playerId_idx" ON "MatchEvent"("organisationId", "playerId");

-- CreateIndex
CREATE INDEX "MatchEvent_organisationId_secondaryPlayerId_idx" ON "MatchEvent"("organisationId", "secondaryPlayerId");

-- CreateIndex
CREATE INDEX "MatchEvent_organisationId_teamId_idx" ON "MatchEvent"("organisationId", "teamId");

-- CreateIndex
CREATE INDEX "PlayerMatchStat_organisationId_playerId_idx" ON "PlayerMatchStat"("organisationId", "playerId");

-- CreateIndex
CREATE INDEX "PlayerMatchStat_organisationId_teamId_idx" ON "PlayerMatchStat"("organisationId", "teamId");

-- CreateIndex
CREATE INDEX "SquadMember_organisationId_playerId_idx" ON "SquadMember"("organisationId", "playerId");

-- CreateIndex
CREATE INDEX "SquadMember_organisationId_teamId_idx" ON "SquadMember"("organisationId", "teamId");

-- CreateIndex
CREATE INDEX "StandingAdjustment_organisationId_divisionId_idx" ON "StandingAdjustment"("organisationId", "divisionId");

-- CreateIndex
CREATE INDEX "StandingAdjustment_organisationId_teamId_idx" ON "StandingAdjustment"("organisationId", "teamId");

-- CreateIndex
CREATE INDEX "Team_organisationId_homeVenueId_idx" ON "Team"("organisationId", "homeVenueId");
