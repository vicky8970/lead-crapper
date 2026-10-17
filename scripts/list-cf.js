const accountId = "20d06ccc95c7c040989e12d9952583b5";
const token = "cfat_9ltlxw9kW9b8vgz6aFUn7mnI4gKRO5tW6MNJiI5106353ebb";

async function listAll() {
  const pagesRes = await fetch(`https://api.cloudflare.com/client/v4/accounts/${accountId}/pages/projects`, {
    headers: { Authorization: `Bearer ${token}` }
  });
  const pagesData = await pagesRes.json();
  console.log("Pages full response:", JSON.stringify(pagesData, null, 2));

  // Check user details / permissions for this token
  const userRes = await fetch("https://api.cloudflare.com/client/v4/user/tokens/verify", {
    headers: { Authorization: `Bearer ${token}` }
  });
  console.log("Token verify:", JSON.stringify(await userRes.json(), null, 2));
}

listAll().catch(console.error);
