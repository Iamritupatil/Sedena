# 01b · Two SonarQube projects, one repo

Goal: Sedena's own quality gate stays green on main, while the demo shop's planted bugs are flagged in a separate SonarQube project.

## The human does this first (on sonarcloud.io)
1. Delete the existing "Sedena" project (Administration → Deletion).
2. + → Analyze new project → choose the Sedena repo → "Set up a monorepo" → create TWO projects:
   - key `iamritupatil_sedena`, name "Sedena"
   - key `iamritupatil_sedena-demo-shop`, name "Sedena demo shop"
3. For each project: Administration → New Code → Number of days: 30.
4. My Account → Security → generate a token. In GitHub: repo Settings → Secrets and variables → Actions → New secret `SONAR_TOKEN` with that token.
5. Tell Tirion the organization key and both project keys if they differ from the above.

## Build (Tirion)
- .github/workflows/sonarqube.yml: on push to main and on pull requests, run the official SonarQube Cloud scan action TWICE:
  - project `iamritupatil_sedena`: sources `.`, exclusions `demo-shop/**`, plus `node_modules`, `dist`, `web/dist`, `runs`.
  - project `iamritupatil_sedena-demo-shop`: sources `demo-shop/src` (and its scripts), tests `demo-shop/test` if present.
  - Both use organization `iamritupatil`, host https://sonarcloud.io, and the SONAR_TOKEN secret. Pull request analysis must work for both, because the Verifier reads the PR quality gate.
- Fill the SonarQube rule key for each planted bug into demo-shop/docs/BUGS.md once the first analysis has run. Replace any bug SonarQube doesn't flag.

## Done when
After a push to main: the "Sedena" project's quality gate is computed and passes with demo-shop excluded, and the "Sedena demo shop" project lists every planted bug under a known rule key.
