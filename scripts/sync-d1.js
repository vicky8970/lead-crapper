import { execSync } from "child_process";
import fs from "fs";
import path from "path";

async function syncLocalToRemote() {
  console.log("Reading local D1 leads...");
  const dumpOut = execSync(
    'npx wrangler d1 execute lead-scraper-db --local --command="SELECT * FROM leads;" --json',
    { encoding: "utf8" }
  );
  
  const jsonRes = JSON.parse(dumpOut);
  const leads = jsonRes[0]?.results || [];

  if (leads.length === 0) {
    console.log("No local leads found to sync.");
    return;
  }

  console.log(`Found ${leads.length} local leads. Preparing sync SQL file...`);

  function escapeSql(val) {
    if (val === null || val === undefined) return "NULL";
    return "'" + String(val).replace(/'/g, "''") + "'";
  }

  const sqlStatements = leads.map((lead) => {
    return `INSERT OR REPLACE INTO leads (source_url, company_name, contact_name, email, phone, website, address, linkedin, twitter, instagram, facebook, raw_json) VALUES (${escapeSql(lead.source_url)}, ${escapeSql(lead.company_name)}, ${escapeSql(lead.contact_name)}, ${escapeSql(lead.email)}, ${escapeSql(lead.phone)}, ${escapeSql(lead.website)}, ${escapeSql(lead.address)}, ${escapeSql(lead.linkedin)}, ${escapeSql(lead.twitter)}, ${escapeSql(lead.instagram)}, ${escapeSql(lead.facebook)}, ${escapeSql(lead.raw_json)});`;
  });

  const sqlFilePath = path.join(process.cwd(), "temp_sync.sql");
  fs.writeFileSync(sqlFilePath, sqlStatements.join("\n"), "utf8");

  console.log("Uploading leads to Cloudflare Remote D1 Database...");
  try {
    const res = execSync(`npx wrangler d1 execute lead-scraper-db --remote --file="${sqlFilePath}"`, {
      encoding: "utf8",
    });
    console.log(res);
    console.log(`Successfully synced all ${leads.length} leads to Cloudflare Remote D1!`);
  } catch (err) {
    console.error("Sync execution error:", err.stdout || err.message);
  } finally {
    if (fs.existsSync(sqlFilePath)) {
      fs.unlinkSync(sqlFilePath);
    }
  }
}

syncLocalToRemote();
