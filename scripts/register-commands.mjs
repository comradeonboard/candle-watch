import { COMMANDS } from "../src/commands.js";

const token = process.env.DISCORD_TOKEN;
const applicationId = process.env.APPLICATION_ID;

if (!token || !applicationId) {
  console.error("DISCORD_TOKEN and APPLICATION_ID must be set.");
  process.exit(1);
}

const response = await fetch(
  `https://discord.com/api/v10/applications/${applicationId}/commands`,
  {
    method: "PUT",
    headers: {
      Authorization: `Bot ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(COMMANDS),
  },
);

if (!response.ok) {
  console.error("Registration failed:", response.status, await response.text());
  process.exit(1);
}

const commands = await response.json();
console.log(`Registered ${commands.length} commands:`);
for (const command of commands) {
  console.log(`- /${command.name}`);
}
