# Golf GPS – Rangefinder (web app)

A free golf GPS that runs in your phone's browser and can be added to your home screen like a normal app.

## What it does
- **Find courses:** a map with town names, "Golf courses near you" sorted by distance, and search by town or course name.
- **Live distances:** front, centre and back of the green from where you're standing, updating as you walk (metres or yards).
- **Elevation:** shows how much higher or lower the green is than you (▲ uphill / ▼ downhill), plus a **"Plays like"** distance.
- **Live wind:** speed, gusts and direction from Open-Meteo, shown relative to your shot (into, helping, cross L→R / R→L). The arrow points the way the wind blows, with "up" meaning toward the green. Also shows temperature and conditions.
- **Hole info:** par, stroke index, length, tee-to-green height change, green depth, and **reach and carry distances to bunkers and water** ahead of you.
- **Tap to measure:** tap anywhere on the map to see distance and height difference from you to that point, and from that point to the green (for layups).
- **Hole switching:** suggests "On the tee of hole X?" when you walk onto the next tee.
- **Satellite or street view**, keeps the screen awake while playing, and remembers recent courses.
- **Weak signal:** works with patchy signal. Course data is kept on the phone for 14 days, and map tiles you've already viewed are cached.

### "Plays like" formula
- `actual distance + height rise` uphill (1 m extra per 1 m up)
- `actual distance − 0.8 × height drop` downhill
- Optional wind adjustment (turn it on or off in ⋯):
  - +0.6 % per km/h headwind
  - −0.3 % per km/h tailwind
  - That is roughly the common "1 % per mph into, ½ % per mph helping" rule.

Elevation comes from ~90 m Copernicus terrain data, so treat it as a good guide, not survey-grade.

## Where the data comes from (all free, no accounts or keys)
| What | Source |
|---|---|
| Map tiles with town and street names | OpenStreetMap |
| Satellite imagery | Esri World Imagery |
| Golf courses, holes, greens, bunkers, water | OpenStreetMap via the Overpass API |
| Town and course search | Nominatim (OpenStreetMap) |
| Wind and weather | Open-Meteo |
| Elevation | Open-Meteo Elevation API |

### If a course has no holes on the map
Many South African courses have every hole mapped in OpenStreetMap, but not all of them. If yours shows "Green not set":
1. Tap **⋯**, then **Set / move green for this hole**.
2. Tap the middle of the green on the satellite map.

It's saved on your phone, so you only do it once per hole. You can use the same option to fix a green whose position looks wrong.

You can also improve the map for everyone by adding holes and greens at openstreetmap.org (`golf=hole` lines from tee to green, `golf=green` areas).

## Putting it on your phone
GPS in the browser only works on a secure `https://` address, so the app needs hosting. GitHub Pages is free.

1. Create a free account at github.com and make a new **public** repository, for example `golf-gps`.
2. Click **uploading an existing file**, select all the files in this folder and drag them in, then **Commit changes**.
3. In the repository go to **Settings → Pages**, set **Source: Deploy from a branch**, choose **Branch: main / (root)**, and save.
4. After a minute your app is at `https://<your-username>.github.io/golf-gps/`.
5. Open that link on your phone:
   - **iPhone (Safari):** Share → **Add to Home Screen**
   - **Android (Chrome):** ⋮ menu → **Add to Home screen** / **Install app**
6. Allow location access when asked. For the best accuracy on iPhone, also check Settings → Privacy → Location Services → Safari Websites → **Precise Location: On**.

Any other static web host (Netlify, Cloudflare Pages and so on) works too.

## Running it on a computer
```
cd golf-gps
npx http-server -p 8080
```
Then open http://localhost:8080. Browsers allow location access on `localhost`.

## Files
All files sit side by side in one folder (no subfolders), so they upload to GitHub in one drag.
```
index.html        layout (course picker + play screen)
style.css         mobile-first, high-contrast styling for sunlight
app.js            app logic, GPS, map, screens
geo.js            distance, bearing, front/back of green maths
osm.js            course search and hole data (Overpass, Nominatim)
weather.js        live wind, wind relative to the shot
elevation.js      terrain elevation and "plays like"
storage.js        settings, cache, your saved greens
sw.js             offline support
leaflet.js/.css   map library (bundled so it works offline)
manifest.json, icon*.png, icon.svg   home-screen app settings and icons
```
