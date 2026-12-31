-- Typed names are for matches of one phone. Two teams sign with their accounts.
DELETE FROM "MatchSignOff" o
USING "MatchState" s
WHERE s."organisationId" = o."organisationId" AND s."fixtureId" = o."fixtureId"
  AND s."twoTeam" AND o."method" = 'typed';
