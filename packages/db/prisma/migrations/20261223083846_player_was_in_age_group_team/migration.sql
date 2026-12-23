-- AlterTable
ALTER TABLE "Player" ADD COLUMN     "wasInAgeGroupTeam" BOOLEAN NOT NULL DEFAULT false;

-- Backfill: everyone who is linked to an age-group team now, by a squad, a lineup or
-- a match event (voided ones too). '\S' is any non-blank text, as in the naming rule.
UPDATE "Player" SET "wasInAgeGroupTeam" = true
WHERE "id" IN (
    SELECT s."playerId" FROM "SquadMember" s JOIN "Team" t ON t."id" = s."teamId" WHERE t."ageGroup" ~ '\S'
    UNION
    SELECT l."playerId" FROM "LineupEntry" l JOIN "Team" t ON t."id" = l."teamId" WHERE t."ageGroup" ~ '\S'
    UNION
    SELECT e."playerId" FROM "MatchEvent" e JOIN "Team" t ON t."id" = e."teamId" WHERE t."ageGroup" ~ '\S'
    UNION
    SELECT e."secondaryPlayerId" FROM "MatchEvent" e JOIN "Team" t ON t."id" = e."teamId" WHERE t."ageGroup" ~ '\S'
);
