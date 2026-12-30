# Scenic View for GNOME Shell

A GNOME Shell extension that adds gaps around maximized and tiled windows and a
**scenic view**: a maximize with larger margins, so more of your wallpaper stays
visible.

GNOME port of [Scenic View for KDE Plasma](https://github.com/twiebe/kde-scenic-view).
It does no automatic tiling. It works with what GNOME already does: maximizing and
half tiling (Super+Left/Right, dragging to screen edges).

## Features

- **Gaps for maximized and tiled windows**, separately for left/right and
  top/bottom, measured to panels (top bar, docks), not to the screen edge. Two
  windows tiled side by side keep the left/right gap between them too.
- **Dragging stays as in GNOME**: windows can be moved up to the top bar, and
  dropping on a screen edge maximizes or tiles at the same spot as without the
  extension.
- **Shadow and rounded corners stay**: GTK and libadwaita apps draw maximized
  windows without shadow and with square corners. By default, maximized windows
  therefore become normal windows sized to the gapped area. Maximizing again
  restores the previous size. Can be switched off (see [Maximize modes](#maximize-modes)).
- **Scenic view**: a shortcut (default **Hyper+Enter, i.e. Ctrl+Alt+Shift+Super+Enter**) toggles the focused window
  into a maximize with larger margins. Press it again and the window goes back to
  where it was.
- **Settings apply right away**, no reload needed.

## Compatibility

| GNOME Shell | Status |
|---|---|
| **50** | Tested (50.6, Wayland, Bazzite): gaps, pseudo-maximize, scenic view, shortcut and settings |
| **51** | Expected to work: all APIs the extension uses were checked against the 51.1 source, but not tested in a session yet |
| 45 – 49 | Not declared in `metadata.json`. The code has fallbacks for the older maximize API, but this is untested |

Wayland only (GNOME 50 and later have no X11 session).

## Installation

Needs `gnome-extensions` (part of GNOME Shell), no root.

```bash
git clone https://github.com/twiebe/gnome-scenic-view.git
cd gnome-scenic-view
./install.sh
```

GNOME Shell loads extension code only at login. After the first installation and
after every update: log out and back in. If `install.sh` could not enable the
extension, run `gnome-extensions enable scenic-view@twiebe.github.com` after logging
in again.

Uninstall with `./uninstall.sh`.

## Configuration

Open the settings with

```bash
gnome-extensions prefs scenic-view@twiebe.github.com
```

or in the Extensions app (or Extension Manager): Scenic View → gear icon / Settings.
The dialog has three groups: Gaps, Maximized Windows and Scenic View. All changes
apply right away.

| Setting | Default | Applies to |
|---|---|---|
| Edges, left/right | 32 px | maximized and tiled windows |
| Edges, top/bottom | 32 px | maximized and tiled windows |
| Keep shadow and rounded corners | on | maximized windows |
| Scenic view margin, left/right | 80 px | scenic view |
| Scenic view margin, top/bottom | 80 px | scenic view |
| Toggle scenic view | Ctrl+Alt+Shift+Super+Enter | shortcut |

Values are in logical pixels. Scenic margins are capped so a window never shrinks
below half the work area.

### Changing the shortcut

The shortcut is the **last row of the Scenic View group**, below the two margin
fields: "Toggle scenic view", with the current shortcut and a pencil icon (scroll down
if the window is small).

1. Click the row. A small window opens: "Press the new shortcut".
2. Press the new combination. It is saved and active right away, no logout needed.
3. Esc cancels, Backspace disables the shortcut.

The shortcut does not show up under Settings → Keyboard → Shortcuts, which lists only
shortcuts of GNOME's own components. If the row is missing after an update, close the
Extensions app completely and open the settings again; it may still have the old
settings dialog loaded.

The shortcut needs Ctrl, Alt, Shift or Super: Hyper and Meta alone are ignored,
because without a key mapped to them Mutter would grab the bare key (e.g. Return)
system-wide. The default is meant for a "Hyper" key in the sense of tools like keyd
(`[hyper:C-A-S-M]`), which sends Ctrl+Alt+Shift+Super; an XKB `Hyper_L` modifier is
something else.

From a terminal:

```bash
gsettings --schemadir ~/.local/share/gnome-shell/extensions/scenic-view@twiebe.github.com/schemas \
  set org.gnome.shell.extensions.scenic-view toggle-scenic-view "['<Shift><Control><Alt><Super>Return']"
```

## How it works

- **Edge gaps:** Mutter always fills its work area (the monitor minus top bar and
  docks) exactly with maximized and tiled windows. So the extension takes the
  maximize or tile back right away and sizes the window itself: to the work area
  minus the gaps. The work area itself stays untouched. Shrinking it (with struts,
  as earlier versions did) would also move the edges where dragging a window
  maximizes or tiles it, and keep windows away from the top bar.
- **Maximize:** see [Maximize modes](#maximize-modes).
- **Tiling:** see [Tiling](#tiling).
- **Scenic view** makes the window a floating window sized to the work area minus
  the scenic margins. Toggling again restores the previous geometry, or maximizes
  or tiles the window again if it was maximized or tiled.
- **Shortcut:** registered with `Main.wm.addKeybinding()` and active in normal mode
  only (not in the overview or on the lock screen).

## Maximize modes

**Keep shadow and rounded corners (default).** When a window gets maximized, the
extension un-maximizes it and sizes it to the gapped area. It stays a normal window
with shadow and rounded corners. The extension tracks this "maximized" state itself:

- Maximizing again (button, double-click, Super+Up) restores the previous size.
- Maximizing a window in scenic view or a tiled window maximizes it (with the normal
  gaps); maximizing it once more restores the size it had before.
- Dragging the window or resizing it makes it a normal window again, at its current
  size. Dropping it on the top screen edge maximizes it again.
- Tiling it (Super+Left/Right) tiles it with gaps, see [Tiling](#tiling).
- Panel, monitor and gap changes are picked up.

Trade-offs: Mutter reports a maximize only after it happened, so the application
briefly gets the maximized state and may redraw once without shadow before it is
sized back. The maximize button shows these windows as *not* maximized, and
applications won't remember being maximized on their next start.

**Real maximize (option off).** Windows maximize normally, filling the work area
**without gaps** (Mutter doesn't allow anything else for maximized windows). GTK and
libadwaita apps draw them without shadow and with square corners. Tiling and scenic
view keep their gaps.

## Tiling

As long as one of the edge gaps is set, tiling (Super+Left/Right, dropping a window on
the left or right screen edge) works like pseudo-maximize: the extension un-tiles the
window and sizes it to that half of the gapped area, with the left/right gap between
the two halves.

- The same shortcut again (Super+Left on a window on the left half) restores the
  previous size, like GNOME does. The other direction moves it to the other half.
- Super+Up maximizes it; maximizing again restores the size from before tiling.
- Dragging or resizing it makes it a normal window, at its current size.

Trade-offs: for GNOME these are normal windows, so two windows tiled side by side no
longer resize together, and Super+Down doesn't restore them (use the tile shortcut
again). Like with maximize, the application briefly gets the tiled state. Mutter
doesn't tell extensions the tile side, so the extension reads it from the window's
geometry.

With both edge gaps at 0, tiling is left to GNOME.

## Known limitations

- **Maximized and tiled windows are normal windows for GNOME** (see the trade-offs
  under [Maximize modes](#maximize-modes) and [Tiling](#tiling)).
- **Lock screen:** the extension stays enabled on the lock screen
  (`session-modes`), so that scenic, maximized and tiled windows keep that state
  across locking and suspend. They are sized again after unlocking, in case the
  monitor changed in between. The shortcut does nothing there. The state is lost
  when the extension is disabled for more than two seconds (GNOME Shell briefly
  re-enables extensions when it disables others, e.g. when locking).

## Troubleshooting

```bash
journalctl --user -b | grep -iE 'scenic|JS ERROR'
```

## Development

```
extension/
  metadata.json   extension metadata (uuid, shell-version, session modes)
  extension.js    GNOME Shell integration: signals, keybinding, settings
  controller.js   window logic (pseudo-maximize, pseudo-tile, scenic view), no GNOME imports
  keys.js         shortcut sanity check
  geometry.js     pure geometry helpers, no GNOME imports
  prefs.js        settings dialog (libadwaita, runs outside the shell)
  schemas/        GSettings schema
tests/            Node tests: geometry, the controller against a Mutter mock,
                  and a smoke test of enable()/disable() against GNOME Shell stubs
```

Run the tests with Node.js 20+:

```bash
npm test
```

The mock models what matters for the window logic: the maximize state changes right
away while the geometry follows only when the client acknowledges, un-maximize
restores the geometry saved at maximize time, maximized and tiled windows are
constrained to the work area or their half of it, the tile shortcut un-tiles a window
tiled to the same side, and size-increment and fixed-size clients. It is not Mutter.

`tests/shell-smoke.test.js` runs `enable()` and `disable()` against small stand-ins
for the GNOME Shell modules (`tests/shell-stubs/`), modeled on the GNOME 50 sources:
for example, `addChrome()` rejects unknown parameters like the real one. This catches
mistakes that would put the extension into the ERROR state, and checks that
`disable()` cleans up everything.

To try changes without logging out, run a nested GNOME Shell (GNOME 49+, needs the
Mutter devkit):

```bash
./install.sh
dbus-run-session gnome-shell --devkit --wayland
```

## License

[MIT](LICENSE) © 2026 Thomas Wiebe
