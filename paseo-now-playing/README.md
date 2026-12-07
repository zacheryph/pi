# Now Playing for Paseo

Control the music on the computer that runs Paseo from a small player in
Paseo's sidebar: Spotify or Apple Music on macOS, and any MPRIS or Windows
media player on Linux and Windows.

![The Now Playing player open above its sidebar row in Paseo](../docs/images/paseo/now-playing.png)

## At a glance

- **Now Playing** sits in the sidebar footer. Press it to open the player:
  album art, track, artist and app, a seek bar, shuffle, previous,
  play/pause, next, repeat and volume.
- Tap or drag the seek bar and the volume bar. Repeat cycles through the
  modes the player has (Spotify has no "repeat one").
- The player follows whichever app is playing. **Settings > Plugins > Now
  Playing** can lock it to Spotify or Apple Music, and turns the album-art
  lookup for streamed Apple Music tracks off.
- When nothing is playing it says so; with Spotify installed but closed it
  offers **Open Spotify**.
- On a phone or a narrow window the player opens as a bottom sheet.

![The player as a bottom sheet in Paseo's phone layout](../docs/images/paseo/now-playing-phone.png)

This is the Default style of
[`bb-plugin-now-playing`](CHANGELOG.md#initial-import), ported from bb to
Paseo; its other styles and its `bb music` command are not part of it. Do not
install the bb plugin's package into Paseo as well.

## How it works

The plugin drives the music app on the computer that runs the Paseo daemon,
whichever client you open it from. It needs no account link or API key.

| Platform | How                                                                                                                                | Needs                                                                                                                                                                 |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| macOS    | JavaScript for Automation (`osascript`) against Spotify or Music. Library artwork comes from Music and is shrunk with `sips`.      | The Spotify desktop app or Apple Music. macOS asks once to let Paseo control each app (System Settings → Privacy & Security → Automation).                            |
| Linux    | MPRIS through `playerctl`: Spotify, browsers, VLC, Rhythmbox and others.                                                           | `playerctl` (`sudo apt install playerctl`), and a daemon that reaches the desktop session's D-Bus. Without `DBUS_SESSION_BUS_ADDRESS` it tries `/run/user/<uid>/bus`. |
| Windows  | The System Media Transport Controls, the same as the media overlay. One PowerShell process serves calls and exits after 30 s idle. | Windows 10 1809 or later with Windows PowerShell. The media controls have no volume, so the player shows none.                                                        |

Streamed Apple Music tracks share no artwork with scripting, so the daemon
asks Apple's public iTunes Search API for the cover, sending only the artist
and title, and accepts only a result by the same artist. The setting turns
this off; library tracks use their own art.

```mermaid
flowchart LR
  panel["Paseo client<br/>sidebar player"] <-->|"now-playing.player.watch<br/>pushes each change"| core["plugin daemon<br/>server/player.ts"]
  panel -->|"control, artwork"| core
  core -->|"one 1 s poll<br/>while any player is open"| backend["server/backends/<br/>osascript, playerctl, PowerShell"]
  backend --> app["music app"]
```

An open player subscribes to `now-playing.player.watch`. The daemon polls the
backend once a second while at least one player is open, in any client, and
pushes only changes; a control's result goes to every open player at once, and
a poll that started before a newer control is dropped. `now-playing.player.artwork`
serves only artwork keys the player reported, from a small cache.

## Limits

- Spotify needs its desktop app. The plugin cannot search or start a playlist:
  pick music in the app.
- Some Linux and Windows players report no shuffle or repeat; those buttons
  then do nothing visible.
- When the iTunes Search API has no match by the same artist, a streamed Apple
  Music track shows a music note.

## Files

| Path               | What it holds                                                                                 |
| ------------------ | --------------------------------------------------------------------------------------------- |
| `index.server.ts`  | Settings, the watch subscription and the control and artwork RPCs                             |
| `server/player.ts` | The core: backend calls, the shared poll loop, the artwork cache                              |
| `server/backends/` | macOS, Linux and Windows backends; `test/fake-playerctl.mjs` plays from a JSON file for tests |
| `server/itunes.ts` | The iTunes Search cover lookup                                                                |
| `shared/`          | The player schema, RPC contracts and settings                                                 |
| `index.client.tsx` | The sidebar footer row and the settings screen                                                |
| `client/`          | The popover, the Default player, the slider and the plain helpers they share                  |
