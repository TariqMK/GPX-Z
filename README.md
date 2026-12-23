![GPX-Z. All your GPX tracks. One view.](assets/banner.png)

See your GPX tracks on a map, with distance, time and climbing for each one. Plan new routes on the map and export them as `.gpx` files. No accounts or tracking. Maps you have already viewed work offline.

Website: [tariqmk.github.io/GPX-Z](https://tariqmk.github.io/GPX-Z/)

**Contents:** [What it does](#what-it-does) · [Privacy](#privacy) · [Download](#download) · [How to use](#how-to-use) · [For developers](#for-developers)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/screenshots/overview-dark.png">
  <img src="assets/screenshots/overview-light.png" alt="GPX-Z with three routes open on an OpenStreetMap map of the Bernese Oberland: the file list in the sidebar, and under the map the selected route's distance, moving time, climb and average speed beside its elevation chart" width="840">
</picture>

## What it does

GPX-Z opens the GPX files that GPS watches, bike computers and route planners make. It shows them on an OpenStreetMap map.

### Many files on one map
Open several rides, runs or walks together and compare them on one map. Each file gets its own colour. You can change the colour, hide a file or close it.

### The numbers for each trip
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/screenshots/stats-dark.png">
  <img src="assets/screenshots/stats-light.png" alt="A bike ride from Interlaken to Lauterbrunnen selected, with All details open under the map: its date, distance, duration, moving time, average speed, climb, descent, lowest and highest points. Its two waypoints show on the map" width="840">
</picture>

Select a file to see its distance, moving time, climb and average speed under the map. Select **All details** for its date, duration, descent, lowest and highest points, and the number of points and waypoints.

### Elevation profile
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/screenshots/profile-dark.png">
  <img src="assets/screenshots/profile-light.png" alt="The pointer on the elevation chart of a walk from Lauterbrunnen to Wengen: the chart shows 1.67 km, 1230 m and a 15% grade, and a marker shows the same point on the map" width="840">
</picture>

See the climbs and descents of the selected file as a chart under the map, with the total up and down and its highest point. Move the pointer along the chart to see the distance, height and slope at that point, and where it is on the map. With the keyboard, select the chart and use the arrow keys.

### Plan a route
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/screenshots/plan-dark.png">
  <img src="assets/screenshots/plan-light.png" alt="A planned hike from the Staubbach Falls to Wengen. Its sections follow the paths up the valley side, and the last one is a straight line. Under the map, the route's distance, climb and descent show beside its elevation chart" width="840">
</picture>

Click the map to draw a new route, for example a hike. Each section between two points is a straight line, or follows paths and roads. Distance, climb and the elevation profile update as you draw. Export the route as a `.gpx` file for your GPS watch, phone or bike computer.

> [!NOTE]
> **Follow paths** finds paths with BRouter (brouter.de), so it needs an internet connection. Straight lines work offline. See [Privacy](#privacy).

### Your files stay as they are
GPX-Z only reads the files you open. It never changes, moves or deletes them. **Export .gpx** writes only the file you choose in the Save dialog.

## Privacy

- No accounts, no tracking, no adverts.
- Your GPX files never leave your computer.
- The app keeps its data in the `GPX-Z-data` folder next to the app.
- To show the map, the app downloads map images from OpenStreetMap (tile.openstreetmap.org). It sends only which part of the map to show, and the app name and version. Like any website, OpenStreetMap also sees your internet address.
- The app keeps downloaded map images in `GPX-Z-data`. Areas you have already viewed work with no internet connection.
- When you plan a route, a section set to **Follow paths** asks BRouter (brouter.de) for a path. The app sends only the two end points of that section, the activity (hiking, walking or cycling), and the app name and version. Like any website, BRouter also sees your internet address. Your files and the rest of the route are not sent.
- Straight-line sections make no connection. A route planned with straight lines only stays on your computer.
- When you select the version number, the app asks GitHub (api.github.com) for the latest release. It sends nothing else and nothing is downloaded.
- Your operating system checks the security certificate of each of these sites, as it does for other apps. To do this, it can contact the organisation that issued the certificate, or Microsoft or Apple.
- **Report a Problem…** opens a page on GitHub in your browser, with the app version and your operating system filled in. Nothing is sent until you submit it there.
- The app keeps a log file, `GPX-Z.log`, in the `GPX-Z-data` folder. It records what the app does and any errors, including file names, to help fix problems. It never leaves your computer unless you send it. To find it, select **View Logs** at the bottom of the sidebar.
- The app makes no other connections.

## Download

GPX-Z runs on Windows 10 or later, macOS 11 or later on Apple Silicon, and Linux (x64). It needs no installation.

1. Open the [Releases page](https://github.com/TariqMK/GPX-Z/releases/latest).
2. Download the file for your system:
   - Windows: `GPX-Z-vX.Y.Z-windows-x64.exe`
   - macOS: `GPX-Z-vX.Y.Z-macos-arm64.zip`
   - Linux: `GPX-Z-vX.Y.Z-linux-x64.tar.gz`
3. Put the app in a folder you can write to, for example **Documents** or **Applications**. The app makes its `GPX-Z-data` folder there.
4. Open it:
   - Windows: double-click `GPX-Z-vX.Y.Z-windows-x64.exe`.
   - macOS: double-click the zip, then open **GPX-Z**. See [Opening on macOS](#opening-on-macos) the first time.
   - Linux: extract the file, then run `GPX-Z.AppImage`.

### Opening on macOS

GPX-Z isn't notarised by Apple, so macOS shows a warning the first time you open it. This is expected and doesn't mean the app is harmful.

1. Open GPX-Z and click **Done** on the warning.
2. Open **System Settings → Privacy & Security**, scroll down to the message saying "GPX-Z" was blocked, and click **Open Anyway**.
3. Enter your password, then click **Open** on the next prompt. You only need to do this once.

<details>
<summary>If you use Terminal</summary>

You can run this instead:

    xattr -dr com.apple.quarantine "/Applications/GPX-Z.app"

</details>

### Removing it

1. Delete the app.
2. Delete the `GPX-Z-data` folder next to it.

On macOS, the system's web view can also keep a small cache. To remove it, delete the `io.gpxz.viewer` folders in `~/Library/WebKit` and `~/Library/Caches`, if they exist.

## How to use

### Open files
1. Select **Open**, or drag GPX files onto the map. On macOS you can also use **File › Open…** (⌘O); on Windows and Linux, press Ctrl+O.
2. Select one or more `.gpx` files.

The map zooms to show the files. A progress bar shows while several files open. Select **Cancel** to stop.

### See the details of a file
1. In **Files**, select the file name.
2. Read the numbers under the map. Select **All details** to see every figure, and **Key figures** to go back.
3. Move the pointer along the elevation chart to see the distance, height and slope at each point.

### Manage the files on the map
- To change a file's colour, select the route icon next to its name.
- To hide or show a file, point to it and select the eye button.
- To close a file, point to it and select the close button. The file on your computer is not changed.

### Plan a route
1. Select the **Plan route** tab at the top of the sidebar. On macOS you can also use **File › Plan Route** (⌘N); on Windows and Linux, press Ctrl+N.
2. Under **Next points**, select **Follow paths** or **Straight line**. For **Follow paths**, select the activity: **Hiking**, **Walking** or **Cycling**.
3. Click the map to add the start point, then click to add each next point.
4. Change the route as needed:
   - To move a point, drag it.
   - To delete a point, right-click it. Backspace deletes the last point.
   - To change one section, click it. Then select **Follow paths**, **Straight line** or **Add point here**.
   - To change all sections, select the other option under **Next points**. Then select the **Change … too** button that shows below it. To keep the sections as they are, add the next point instead.
   - To remove all points, select **Clear**.
   - To undo or redo, use the arrow buttons, or ⌘Z and ⇧⌘Z (Ctrl+Z and Ctrl+Y on Windows and Linux).
5. Type a name for the route in the name box. To change its colour, select the route icon next to the name.
6. Select **Save as track** or **Save as route**:
   - **Track** keeps the exact line. Every app and device reads it. Use this if you are not sure.
   - **Route** lets your device work out its own path between the points.
7. Select **Export .gpx**, then choose where to save the file.

The exported file then shows in **Files** like any other file.

Your open files stay on the map while you plan. You can select **Files** and then **Plan route** again: the route is kept while the app is open.

> [!NOTE]
> Sections that follow paths get heights from BRouter. Straight-line sections have no heights, so a route drawn only with straight lines has no elevation profile.

> [!WARNING]
> A planned route is not saved until you export it. If you close the window first, GPX-Z asks before it discards a route that has points.

### Check for updates
1. Select the version number next to **GPX-Z** at the top of the sidebar.
2. Read the result. If a newer version is available, select **Open release page** to download it from GitHub.

The app checks only when you select the version number. It never downloads or installs anything itself.

### Report a problem
1. Select **Report a Problem…** at the bottom of the sidebar. On macOS you can also use **Help › Report a Problem…**. A form opens in your browser.
2. Describe what happened and how to make it happen again.
3. To add the log file, select **View Logs** in the app, then drag `GPX-Z.log` into the form. The log can contain the names of files and folders, and issues on GitHub are public. Read the log first.
4. Select the button to submit the form.

You need a free GitHub account. If the app does not open, use these links: [report a bug](https://github.com/TariqMK/GPX-Z/issues/new?template=bug.yml) or [suggest an idea](https://github.com/TariqMK/GPX-Z/issues/new?template=idea.yml).

## For developers

Building the app yourself or changing it? Everything you need is below.

<details>
<summary><strong>Run from source</strong></summary>

You need [Node.js](https://nodejs.org) and [Rust](https://rustup.rs). On Linux, also install the [Tauri system packages](https://v2.tauri.app/start/prerequisites/#linux).

1. Install the web packages:

       npm install

2. Start the app:

       npm run tauri dev

From source, the app shows version `v0.0.0-dev` and keeps its data in `GPX-Z-data/` in the project folder.

</details>

<details>
<summary><strong>Run the tests</strong></summary>

The Rust tests bundle the built web files, so build them first:

    npm run check
    npm run build
    cargo test --manifest-path src-tauri/Cargo.toml

To check a finished build, start it with `--self-test`. It prints `GPX-Z vX.Y.Z` and exits with code 0, or lists what is missing and exits with code 1.

</details>

<details>
<summary><strong>Update the screenshots and brand images</strong></summary>

Screenshots come from the real web UI in a headless browser, with made-up routes read by the app's own parser. Map images come from the app's cache in `GPX-Z-data/tiles`; missing ones are downloaded once from OpenStreetMap. The planned route in the `plan` screenshots gets its paths from BRouter, as in the app. Set `SHOWN_VERSION` (for example `SHOWN_VERSION=1.2.0 npm run screenshots`) to show a version that isn't tagged yet.

    npm run screenshots

The icon files, banner and social card are drawn from `assets/icon/gpx-z.svg` and `assets/icon/gpx-z-small.svg`. This needs Python 3.10 or later with PySide6:

    python assets/make_assets.py

After this script runs, refresh the copies the website uses:

1. Copy `assets/icon/gpx-z.svg` to `docs/icon.svg`.
2. Copy `assets/social-card.png` to `docs/social-card.png`.
3. Make `docs/apple-touch-icon.png` again from `assets/icon/gpx-z.png`, at 180 x 180 px.

</details>

<details>
<summary><strong>Update the website</strong></summary>

The website is in `docs/`. GitHub Pages serves it from `main` / `docs` at https://tariqmk.github.io/GPX-Z/. It is plain HTML, CSS and JavaScript, with no build step.

- `docs/index.html` holds the text. `docs/app.js` draws the app previews from made-up routes and fills in the download links from the latest release.
- The colours at the top of `docs/style.css` copy the tokens in `src/styles.css`. When the app's colours change, change them there too.
- The download links find the release files by the end of their names: `windows-x64.exe`, `macos-arm64.zip` and `linux-x64.tar.gz`. If you rename the release files, change `ASSET` in `docs/app.js`.

To preview it, serve the folder, then open http://127.0.0.1:8765:

    python3 -m http.server 8765 --bind 127.0.0.1 --directory docs

</details>

<details>
<summary><strong>Creating a Release</strong></summary>

Releases are made by the **Release** workflow in GitHub Actions. It builds Windows x64, macOS Apple Silicon and Linux x64, runs the self-test on each build, then creates the release.

1. On GitHub, open **Actions** > **Release** > **Run workflow**.
2. In **Use workflow from**, select the branch. Use `main` for a normal release.
3. In **Release type**, select one:
   - **draft**: a draft release that only you can see. Publish it on the Releases page when ready.
   - **public**: a published release.
   - **test**: builds and checks all three systems and attaches the files to the workflow run only. It makes no version, tag or release. Use it for the first run, and after any change to the workflow.
4. In **Version increment**, select **patch**, **minor** or **major**.
5. Select **Run workflow**.

The workflow finds the highest existing `vX.Y.Z` (tags and releases, drafts included) and adds the increment. It writes the version into the build only and never commits to the repository. The tag goes on the commit that was built, after all three builds pass.

**Branch builds.** Select another branch in **Use workflow from** to test work that isn't on `main`. The version gets the branch name and a build number, for example `v1.5.0-new-sync.1`. A public branch build is a GitHub pre-release and is never offered as the latest release.

No secrets are needed. The macOS app is not signed or notarised.

</details>
