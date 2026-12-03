/*
 * @Dieg0Js - 2023
 * https://github.com/Dieg0Js/gnome-clipboard-indicator
 *
 * Fork of Clipman from popov895
 * https://github.com/popov895/Clipman
 */

"use strict";

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {Extension, gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';

const legacySplitter = "#+#-#+#";
const historyHeader = `${legacySplitter}clipboard-indicator-v1\n`;
const historySize = 15;
const thumbnailSize = 64;
const maxImageBytes = 32 * 1024 * 1024;
const clipboardType = St.ClipboardType.CLIPBOARD;
const selectionType = Meta.SelectionType.SELECTION_CLIPBOARD;
const imageMimeTypes = ["image/png", "image/jpeg", "image/webp", "image/gif", "image/bmp", "image/tiff"];
const imageIdPattern = /^[0-9a-f]{64}$/;

const sensitiveMimeTypes = ["x-kde-passwordManagerHint"];

const ClipboardManager = GObject.registerClass(
    {
        Signals: {
            changed: {},
        },
    },
    class ClipboardManager extends GObject.Object {
        _init() {
            super._init();

            this._clipboard = St.Clipboard.get_default();
            this._readSerial = 0;
            this._selection = global.display.get_selection();
            this._selectionOwnerChangedId = this._selection.connect(
                "owner-changed",
                (_, type) => {
                    if (type === selectionType) {
                        this.emit("changed");
                    }
                }
            );
        }

        destroy() {
            this.cancelRead();
            this._selection.disconnect(this._selectionOwnerChangedId);
        }

        getEntry(callback) {
            this.cancelRead();
            const readSerial = this._readSerial;
            const mimeTypes = this._clipboard.get_mimetypes(clipboardType) ?? [];
            if (sensitiveMimeTypes.some(type => mimeTypes.includes(type))) {
                callback(null);
                return;
            }

            const readText = () => {
                this._clipboard.get_text(clipboardType, (_, text) => {
                    if (readSerial === this._readSerial) {
                        const content = text?.trim();
                        callback(content ? {text: content} : null);
                    }
                });
            };
            const mimeType = imageMimeTypes.find(type => mimeTypes.includes(type));
            if (!mimeType) {
                readText();
                return;
            }

            const stream = Gio.MemoryOutputStream.new_resizable();
            this._imageRead = new Gio.Cancellable();
            this._selection.transfer_async(
                selectionType, mimeType, maxImageBytes + 1, stream, this._imageRead,
                (selection, result) => {
                    let bytes;
                    try {
                        selection.transfer_finish(result);
                        stream.close(null);
                        bytes = stream.steal_as_bytes();
                    } catch (error) {
                        if (!error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)) {
                            logError(error, "Could not read clipboard image");
                        }
                    }

                    if (readSerial !== this._readSerial) {
                        return;
                    }
                    this._imageRead = null;
                    const size = bytes?.get_size();
                    if (!size || size > maxImageBytes) {
                        readText();
                        return;
                    }
                    const id = GLib.compute_checksum_for_bytes(GLib.ChecksumType.SHA256, bytes);
                    callback({id, mimeType, bytes});
                }
            );
        }

        cancelRead() {
            this._readSerial++;
            this._imageRead?.cancel();
            this._imageRead = null;
        }

        setEntry(entry) {
            if (entry.mimeType) {
                const bytes = entry.bytes ?? entry.file.load_bytes(null)[0];
                this._clipboard.set_content(clipboardType, entry.mimeType, bytes);
            } else {
                this._clipboard.set_text(clipboardType, entry.text);
            }
        }

        clear() {
            this.cancelRead();
            this._clipboard.set_content(clipboardType, "", new GLib.Bytes(null));
        }
    }
);

class HistoryStore {
    constructor(uuid) {
        const cacheDir = Gio.File.new_for_path(GLib.get_user_cache_dir());
        const directory = cacheDir.get_child(uuid);
        this._database = directory.get_child("database");
        this._imageDirectory = directory.get_child("images");
        // The original GNOME 45 port used Extension.uuid before an instance existed.
        const legacyCache = cacheDir.resolve_relative_path("undefined/database");
        if (!this._database.query_exists(null) && legacyCache.query_exists(null)) {
            this._database = legacyCache;
        }
    }

    load() {
        try {
            const [, contents] = this._database.load_contents(null);
            const data = new TextDecoder().decode(contents, {ignoreBOM: true});
            if (!data.startsWith(historyHeader)) {
                return data.split(legacySplitter).slice(0, -1).filter(Boolean)
                    .slice(-historySize).reverse().map(text => ({text}));
            }

            const history = [];
            for (const entry of JSON.parse(data.slice(historyHeader.length)).slice(0, historySize)) {
                if (typeof entry?.text === "string" && entry.text) {
                    history.push({text: entry.text});
                } else if (imageMimeTypes.includes(entry?.mimeType) && imageIdPattern.test(entry.id)) {
                    const file = this._imageDirectory.get_child(entry.id);
                    if (file.query_exists(null)) {
                        history.push({id: entry.id, mimeType: entry.mimeType, file});
                    }
                }
            }
            return history;
        } catch (error) {
            if (!error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND)) {
                logError(error, "Could not load clipboard history");
            }
            return [];
        }
    }

    saveImage(entry) {
        try {
            const file = this._imageDirectory.get_child(entry.id);
            if (!file.query_exists(null)) {
                this._write(file, entry.bytes.get_data());
            }
            return {id: entry.id, mimeType: entry.mimeType, file};
        } catch (error) {
            logError(error, "Could not save clipboard image");
            return entry;
        }
    }

    save(entries) {
        try {
            const history = [];
            const imageIds = new Set();
            for (const entry of entries) {
                if (entry.text) {
                    history.push({text: entry.text});
                } else if (entry.file) {
                    history.push({id: entry.id, mimeType: entry.mimeType});
                    imageIds.add(entry.id);
                }
            }

            const data = history.length ? historyHeader + JSON.stringify(history) : "";
            this._write(this._database, new TextEncoder().encode(data));
            this._removeUnusedImages(imageIds);
        } catch (error) {
            logError(error, "Could not save clipboard history");
        }
    }

    _write(file, data) {
        const parent = file.get_parent();
        if (!parent.query_exists(null)) {
            parent.make_directory_with_parents(null);
        }
        GLib.file_set_contents_full(file.get_path(), data, GLib.FileSetContentsFlags.CONSISTENT, 0o600);
    }

    _removeUnusedImages(imageIds) {
        if (!this._imageDirectory.query_exists(null)) {
            return;
        }

        const files = this._imageDirectory.enumerate_children("standard::name", Gio.FileQueryInfoFlags.NONE, null);
        try {
            for (let info = files.next_file(null); info; info = files.next_file(null)) {
                const name = info.get_name();
                if (imageIdPattern.test(name) && !imageIds.has(name)) {
                    files.get_child(info).delete(null);
                }
            }
        } finally {
            files.close(null);
        }
    }
}

const HistoryMenuSection = class extends PopupMenu.PopupMenuSection {
    constructor() {
        super();

        this.section = new PopupMenu.PopupMenuSection();
        this.scrollView = new St.ScrollView({
            overlay_scrollbars: true,
            style_class: "popuphistorymenusection",
        });
        if (this.scrollView.set_child) {
            this.scrollView.set_child(this.section.actor);
        } else {
            // GNOME Shell 45 exposes the scrollable child via Clutter.Container.
            this.scrollView.add_actor(this.section.actor);
        }
        const menuSection = new PopupMenu.PopupMenuSection();
        menuSection.actor.add_child(this.scrollView);
        this.addMenuItem(menuSection);
    }

    destroy() {
        this.section.destroy();
        super.destroy();
    }
};

const PanelIndicator = GObject.registerClass(
    class PanelIndicator extends PanelMenu.Button {
        _init(uuid) {
            super._init(0, _("Clipboard Indicator"));

            this._history = new HistoryStore(uuid);

            this.menu.actor.add_style_class_name("panelmenu-button");

            this._buildIcon();
            this._buildMenu();

            this._clipboard = new ClipboardManager();
            this._clipboardChangedId = this._clipboard.connect("changed", () => {
                this._setCurrentMenuItem(null);
                this._clipboard.getEntry(entry => this._onClipboardChanged(entry));
            });

            const section = this._historyMenuSection.section;
            for (const entry of this._history.load()) {
                section.addMenuItem(this._createMenuItem(entry));
            }
            this._updateUi();
            this._clipboard.getEntry(entry => {
                if (entry) {
                    this._setCurrentMenuItem(this._findMenuItem(entry));
                }
            });
        }

        destroy() {
            this._clipboard.disconnect(this._clipboardChangedId);
            this._clipboard.destroy();

            super.destroy();
        }

        _buildIcon() {
            this._icon = new St.Icon({
                gicon: new Gio.ThemedIcon({ name: "edit-paste-symbolic" }),
                style_class: "system-status-icon",
            });
            this.add_child(this._icon);
        }

        _buildMenu() {
            this._historyMenuSection = new HistoryMenuSection();
            this.menu.addMenuItem(this._historyMenuSection);

            this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

            this._clearMenuItem = new PopupMenu.PopupMenuItem(_("Clear"));
            this._clearMenuItem.connect("activate", () => {
                this.menu.close();
                if (this._currentMenuItem) {
                    this._clipboard.clear();
                } else {
                    this._clipboard.cancelRead();
                }
                this._historyMenuSection.section.removeAll();

                this._updateUi();
                this._saveHistory();
            });
            this.menu.addMenuItem(this._clearMenuItem);

            this.menu.connect("open-state-changed", (...[, open]) => {
                if (open) {
                    const {scrollView} = this._historyMenuSection;
                    const adjustment = scrollView.get_vadjustment?.() ??
                        scrollView.vscroll.adjustment;
                    adjustment.value = 0;
                }
            });
        }

        _saveHistory() {
            const entries = this._historyMenuSection.section._getMenuItems().map(item => item.entry);
            this._history.save(entries);
        }

        _createMenuItem(entry) {
            const menuItem = new PopupMenu.PopupMenuItem(entry.text ?? _("Image"));
            menuItem.entry = entry;
            if (entry.mimeType) {
                const thumbnail = new St.Icon({
                    gicon: entry.file ? Gio.FileIcon.new(entry.file) : Gio.BytesIcon.new(entry.bytes),
                    icon_size: thumbnailSize,
                    x_align: Clutter.ActorAlign.START,
                });
                menuItem.accessible_name = _("Image");
                menuItem.insert_child_below(thumbnail, menuItem.label);
                menuItem.label.hide();
            } else {
                menuItem.label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            }

            menuItem.connect("activate", () => {
                this.menu.close();
                try {
                    this._clipboard.setEntry(entry);
                } catch (error) {
                    logError(error, "Could not restore clipboard item");
                    Main.notifyError(_("Clipboard Indicator"), _("Could not restore the clipboard item"));
                }
            });
            menuItem.connect("destroy", () => {
                if (this._currentMenuItem === menuItem) {
                    this._currentMenuItem = null;
                }
            });

            const deleteIcon = new St.Icon({
                gicon: new Gio.ThemedIcon({ name: "window-close-symbolic" }),
                style_class: "system-status-icon",
            });
            const deleteButton = new St.Button({
                can_focus: true,
                accessible_name: _("Delete item"),
                child: deleteIcon,
                style_class: "toolbutton",
            });
            deleteButton.connect("clicked", () => {
                if (this._historyMenuSection.section.numMenuItems === 1) {
                    this.menu.close();
                }

                this._destroyMenuItem(menuItem);
                this._updateUi();
                this._saveHistory();
            });

            const boxLayout = new St.BoxLayout({
                style_class: "toolbuttonnpanel",
                x_align: Clutter.ActorAlign.END,
                x_expand: true,
            });
            boxLayout.add_child(deleteButton);
            menuItem.add_child(boxLayout);

            return menuItem;
        }

        _destroyMenuItem(menuItem) {
            if (this._currentMenuItem === menuItem) {
                this._clipboard.clear();
            }
            menuItem.destroy();
        }

        _setCurrentMenuItem(menuItem) {
            if (this._currentMenuItem === menuItem) {
                return;
            }

            this._currentMenuItem?.setOrnament(PopupMenu.Ornament.NONE);
            this._currentMenuItem = menuItem;
            this._currentMenuItem?.setOrnament(PopupMenu.Ornament.DOT);
        }

        _updateUi() {
            this.visible = this._historyMenuSection.section.numMenuItems > 0;
        }

        _findMenuItem(entry) {
            return this._historyMenuSection.section._getMenuItems().find(item =>
                entry.mimeType ? entry.id === item.entry.id : entry.text === item.entry.text);
        }

        _onClipboardChanged(entry) {
            if (!entry) {
                return;
            }

            const section = this._historyMenuSection.section;
            let item = this._findMenuItem(entry);
            if (item && item === section.firstMenuItem) {
                this._setCurrentMenuItem(item);
                return;
            }
            if (item) {
                section.moveMenuItem(item, 0);
            } else {
                const oldItems = section._getMenuItems().slice(historySize - 1);
                const storedEntry = entry.mimeType ? this._history.saveImage(entry) : entry;
                item = this._createMenuItem(storedEntry);
                section.addMenuItem(item, 0);
                for (const oldItem of oldItems) {
                    oldItem.destroy();
                }
            }

            this._setCurrentMenuItem(item);
            this._updateUi();
            this._saveHistory();
        }
    }
);

export default class ClipboardIndicatorExtension extends Extension {
    enable() {
        this._indicator = new PanelIndicator(this.uuid);
        Main.panel.addToStatusArea(this.uuid, this._indicator);
    }

    disable() {
        this._indicator?.destroy();
        this._indicator = null;
    }
}
