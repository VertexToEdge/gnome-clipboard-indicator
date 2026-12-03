# Clipboard Indicator

![screenshot_5721](https://user-images.githubusercontent.com/30718505/227160124-3615b183-c554-404e-ba8a-113f904bc5e2.png)

A minimalist Clipboard management extension for the Gnome Shell.

It allows you to:

- VIEW the last 15 copied text and image items, with thumbnails for images
- SELECT an item to restore it to the clipboard, then paste it in the target app
- DELETE items from history (X button)
- CLEAR items history (Clear button)

Clipboard history is stored in the user cache directory. The extension records PNG, JPEG, WebP, GIF, BMP, and TIFF clipboard images up to 32 MiB per item.

When items history is greater than 15 it auto pop items also from cache. 

It hides completely when the Clipboard is empty.

# Classic Installation
Install the extension from the official gnome extension page:
- https://extensions.gnome.org/extension/5721/clipboard-indicator/

# Manual Installation
Clone the repository to ~/.local/share/gnome-shell/extensions/ and restart the shell:

    git clone https://github.com/Dieg0Js/gnome-clipboard-indicator.git ~/.local/share/gnome-shell/extensions/clipboard-indicator@Dieg0Js.github.io

Fork of Clipman from popov895
 * https://github.com/popov895/Clipman
