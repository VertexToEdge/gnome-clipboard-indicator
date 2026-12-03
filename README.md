# Clipboard Indicator

![screenshot_5721](https://user-images.githubusercontent.com/30718505/227160124-3615b183-c554-404e-ba8a-113f904bc5e2.png)

A minimalist Clipboard management extension for the Gnome Shell.

It allows you to:

- VIEW the last 15 copied text and image items, with image thumbnails and each new item's copy time and active window title
- SELECT an item to restore it to the clipboard, then paste it in the target app
- PRESS Super+V in an app to open paste history near the text cursor. Use the arrow keys and Enter to paste, or Escape to close the menu.
- DELETE items from history (X button)
- CLEAR items history (Clear button)

Clipboard history is stored in the user cache directory. The extension records PNG, JPEG, WebP, GIF, BMP, and TIFF clipboard images up to 32 MiB per item.

When items history is greater than 15 it auto pop items also from cache. 

It hides completely when the Clipboard is empty.

Change or disable the paste history shortcut in **Clipboard Indicator → Settings → Keyboard Shortcuts**. The popup uses the pointer or focused window when the app doesn't report its text cursor position.

## Use Super+V on Ubuntu

Ubuntu assigns **Super+V** to the notification list by default. To free it for Clipboard Indicator, open **Settings → Keyboard → Keyboard Shortcuts → View and Customize Shortcuts → System → Show the notification list** and assign a different key combination. [Ubuntu keyboard shortcut settings](https://help.ubuntu.com/stable/ubuntu-help/keyboard-shortcuts-set.html)

# Classic Installation
Install the extension from the official gnome extension page:
- https://extensions.gnome.org/extension/5721/clipboard-indicator/

# Manual Installation
From a checkout of the repository, package and install the extension:

    gnome-extensions pack
    gnome-extensions install clipboard-indicator@Dieg0Js.github.io.shell-extension.zip

Log out and back in, then enable the extension:

    gnome-extensions enable clipboard-indicator@Dieg0Js.github.io

Fork of Clipman from popov895
 * https://github.com/popov895/Clipman
