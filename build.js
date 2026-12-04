// Fetches and filters the headlines once, then writes public/stories.json.
// GitHub Actions runs this on a schedule; GitHub Pages then serves the public/ folder.
const fs = require('fs');
const path = require('path');
const { getStories } = require('./server.js');

(async () => {
  const data = await getStories();
  if (!data.stories.length) throw new Error('No stories fetched; keeping the previous version.');
  fs.writeFileSync(path.join(__dirname, 'public', 'stories.json'), JSON.stringify(data));
  console.log(`Wrote ${data.stories.length} stories (${data.hidden} crime hidden, ${data.paywalled} paywalled skipped).`);
})().catch((e) => { console.error(e); process.exit(1); });
