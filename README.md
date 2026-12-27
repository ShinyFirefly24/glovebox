# Glovebox

Service records, project checklists, disassembly photos and gas mileage for your vehicles.

## Put it on GitHub

1. Create a repository, for example `glovebox`.
2. Choose **Add file**, then **Upload files**, and drag in every file from this set. There are no folders.
3. Choose **Commit changes**.
4. Open **Settings**, then **Pages**. Under **Branch** pick `main` and `/ (root)`, then **Save**.
5. After a minute or two the app is at `https://YOUR-USERNAME.github.io/glovebox/`.

## Update it

Upload only the files that changed, with the same names. When `index.html`, `styles.css` and `app.js` all change, upload them together. GitHub replaces the old ones. Close and reopen the app to see the change. Updating never touches your records.

| File | What it controls |
| --- | --- |
| `index.html` | Page layout and the forms |
| `styles.css` | Colours, spacing, light and dark mode |
| `app.js` | Everything the app does |
| `sw.js` | Offline use |
| `fonts.css` | The built-in fonts |
| `manifest.webmanifest` | Name and icon when installed |
| `icon-192.png`, `icon-512.png`, `apple-touch-icon.png` | Icons |

## Your records

Records and photos are stored in the browser on the device you enter them on. They are never sent to GitHub, so a public repository does not expose your VIN or photos. Devices do not sync by themselves: use **Settings**, then **Save backup** and **Restore backup**, to copy records between them.

On an iPhone, add the app to the Home Screen before you start entering records. The Home Screen app and Safari keep separate storage.
