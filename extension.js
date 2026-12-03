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
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as BoxPointer from 'resource:///org/gnome/shell/ui/boxpointer.js';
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
const shortcutKey = "open-paste-history";
const pasteModifiers = Clutter.ModifierType.SHIFT_MASK | Clutter.ModifierType.CONTROL_MASK |
    Clutter.ModifierType.MOD1_MASK | Clutter.ModifierType.MOD4_MASK |
    Clutter.ModifierType.SUPER_MASK | Clutter.ModifierType.HYPER_MASK | Clutter.ModifierType.META_MASK;

const sensitiveMimeTypes = ["x-kde-passwordManagerHint"];
const copyTimeFormat = new Intl.DateTimeFormat(undefined, {dateStyle: "medium", timeStyle: "short"});

const ClipboardManager = GObject.registerClass(
    {
        Signals: {
            changed: {param_types: [GObject.TYPE_BOOLEAN]},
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
                (_, type, owner) => {
                    if (type !== selectionType)
                        return;

                    // Mutter keeps the existing contents in memory when the original owner exits.
                    const recovered = this._ownerLost && !!owner && owner instanceof Meta.SelectionSourceMemory;
                    this._ownerLost = !owner;
                    if (!this._settingEntry)
                        this.emit("changed", !!owner && !recovered);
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
            this.cancelRead();
            this._settingEntry = true;
            try {
                if (entry.mimeType) {
                    const bytes = entry.bytes ?? entry.file.load_bytes(null)[0];
                    this._clipboard.set_content(clipboardType, entry.mimeType, bytes);
                } else {
                    this._clipboard.set_text(clipboardType, entry.text);
                }
            } finally {
                this._settingEntry = false;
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
                const copyInfo = {
                    copiedAt: Number.isSafeInteger(entry?.copiedAt) ? entry.copiedAt : undefined,
                    windowTitle: typeof entry?.windowTitle === "string" ? entry.windowTitle : undefined,
                };
                if (typeof entry?.text === "string" && entry.text) {
                    history.push({text: entry.text, ...copyInfo});
                } else if (imageMimeTypes.includes(entry?.mimeType) && imageIdPattern.test(entry.id)) {
                    const file = this._imageDirectory.get_child(entry.id);
                    if (file.query_exists(null)) {
                        history.push({id: entry.id, mimeType: entry.mimeType, file, ...copyInfo});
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
            const {id, mimeType, copiedAt, windowTitle} = entry;
            return {id, mimeType, file, copiedAt, windowTitle};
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
                const {text, id, mimeType, file, copiedAt, windowTitle} = entry;
                if (text) {
                    history.push({text, copiedAt, windowTitle});
                } else if (file) {
                    history.push({id, mimeType, copiedAt, windowTitle});
                    imageIds.add(id);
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

    get adjustment() {
        return this.scrollView.get_vadjustment?.() ?? this.scrollView.vscroll.adjustment;
    }
};

function createHistoryRow(entry) {
    const row = new PopupMenu.PopupMenuItem(entry.text?.replace(/\s+/g, " ") ?? _("Image"), {
        style_class: "clipboard-history-row",
    });
    row.entry = entry;
    row.label.add_style_class_name("clipboard-history-content");
    row.label.y_expand = false;
    row.label.clutter_text.single_line_mode = true;
    row.label.clutter_text.ellipsize = Pango.EllipsizeMode.END;

    row.remove_child(row.label);
    if (entry.mimeType) {
        row.add_child(new St.Icon({
            gicon: entry.file ? Gio.FileIcon.new(entry.file) : Gio.BytesIcon.new(entry.bytes),
            icon_size: thumbnailSize,
            y_align: Clutter.ActorAlign.CENTER,
        }));
    }

    const vertical = St.BoxLayout.prototype.set_orientation
        ? {orientation: Clutter.Orientation.VERTICAL} : {vertical: true};
    const details = new St.BoxLayout({
        ...vertical,
        style_class: "clipboard-history-details",
        x_expand: true,
        y_align: Clutter.ActorAlign.CENTER,
    });
    row.copyInfoLabel = new St.Label({style_class: "clipboard-history-copy-info", opacity: 190});
    row.copyInfoLabel.clutter_text.single_line_mode = true;
    row.copyInfoLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
    details.add_child(row.label);
    details.add_child(row.copyInfoLabel);
    row.add_child(details);
    updateCopyInfoLabel(row);
    return row;
}

function updateCopyInfoLabel(row) {
    const {copiedAt, windowTitle} = row.entry;
    const time = new Date(copiedAt);
    const date = Number.isNaN(time.getTime()) ? "" : copyTimeFormat.format(time);
    row.copyInfoLabel.text = [date, windowTitle].filter(Boolean).join(" · ");
    row.copyInfoLabel.visible = !!row.copyInfoLabel.text;
}

function getCopyInfo() {
    const window = global.display.focus_window;
    const title = window?.get_title() ||
        (window && Shell.WindowTracker.get_default().get_window_app(window)?.get_name());
    return {
        copiedAt: Date.now(),
        windowTitle: title?.replace(/\s+/g, " ").trim() || undefined,
    };
}

class PasteHistory {
    constructor(restoreEntry) {
        this._restoreEntry = restoreEntry;
        this._anchor = new Clutter.Actor({opacity: 0});
        Main.uiGroup.add_child(this._anchor);

        this._menu = new PopupMenu.PopupMenu(this._anchor, 0.1, St.Side.TOP);
        this._menu.actor.add_style_class_name("clipboard-paste-history");
        Main.uiGroup.add_child(this._menu.actor);
        this._menu.actor.hide();

        this._menuManager = new PopupMenu.PopupMenuManager(this._anchor);
        this._menuManager.addMenu(this._menu);
        this._historySection = new HistoryMenuSection();
        this._menu.addMenuItem(this._historySection);
        this._menu.actor.connect("captured-event", (_, event) => this._onKeyEvent(event));

        Main.inputMethod.connectObject("cursor-location-changed", (_, rect) => {
            this._caret = {
                x: rect.get_x(), y: rect.get_y(),
                width: Math.max(rect.get_width(), 1), height: Math.max(rect.get_height(), 1),
            };
        }, this._anchor);
        global.display.connectObject("notify::focus-window", () => {
            this._caret = null;
        }, this._anchor);
    }

    open(entries) {
        if (this._menu.isOpen)
            return;
        this._cancelPaste();
        const window = global.display.focus_window;
        if (!window)
            return;
        if (!entries.length) {
            Main.notify(_("Clipboard Indicator"), _("Clipboard history is empty"));
            return;
        }

        this._targetWindow = window;
        this._terminal = Main.inputMethod.contentPurpose === Clutter.InputContentPurpose.TERMINAL;
        const {x, y, width, height} = this._getAnchorRect(window);
        this._anchor.set_position(x, y);
        this._anchor.set_size(width, height);

        const {section} = this._historySection;
        section.removeAll();
        for (const entry of entries) {
            const row = createHistoryRow(entry);
            row.connect("activate", () => this._paste(entry));
            row.connect("key-focus-in", () => this._scrollTo(row));
            section.addMenuItem(row);
        }
        this._menu.open(BoxPointer.PopupAnimation.NONE);
        this._historySection.adjustment.value = 0;
        section.firstMenuItem.grab_key_focus();
    }

    _getAnchorRect(window) {
        const frame = window.get_frame_rect();
        const inside = (x, y) => x >= frame.x && y >= frame.y &&
            x < frame.x + frame.width && y < frame.y + frame.height;

        if (Main.inputMethod.currentFocus && this._caret && inside(this._caret.x, this._caret.y))
            return this._caret;

        const [x, y] = global.get_pointer();
        if (inside(x, y))
            return {x, y, width: 1, height: 1};

        return {x: frame.x + frame.width / 2, y: frame.y + frame.height / 2, width: 1, height: 1};
    }

    _onKeyEvent(event) {
        if (event.type() !== Clutter.EventType.KEY_PRESS)
            return Clutter.EVENT_PROPAGATE;

        const key = event.get_key_symbol();
        const rows = this._historySection.section._getMenuItems();
        const index = rows.indexOf(global.stage.get_key_focus());
        if (key === Clutter.KEY_Down || key === Clutter.KEY_Up) {
            const step = key === Clutter.KEY_Down ? 1 : -1;
            const next = index < 0 ? 0 : (index + step + rows.length) % rows.length;
            rows[next]?.grab_key_focus();
            return Clutter.EVENT_STOP;
        }
        if (key === Clutter.KEY_Return || key === Clutter.KEY_KP_Enter) {
            rows[index]?.activate(event);
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    }

    _scrollTo(row) {
        if (!row.has_allocation())
            return;

        const {adjustment} = this._historySection;
        const {y1, y2} = row.get_allocation_box();
        if (y1 < adjustment.value)
            adjustment.value = y1;
        else if (y2 > adjustment.value + adjustment.page_size)
            adjustment.value = y2 - adjustment.page_size;
    }

    _paste(entry) {
        const target = this._targetWindow;
        this._menu.close(BoxPointer.PopupAnimation.NONE);
        if (!this._restoreEntry(entry))
            return;

        const deadline = GLib.get_monotonic_time() + 500_000;
        this._pasteSource = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 30, () => {
            const sameTarget = global.display.focus_window === target && Main.actionMode === Shell.ActionMode.NORMAL;
            const [, , modifiers] = global.get_pointer();
            const holdingModifier = (modifiers & pasteModifiers) !== 0;
            if (sameTarget && holdingModifier && GLib.get_monotonic_time() < deadline)
                return GLib.SOURCE_CONTINUE;

            this._pasteSource = 0;
            if (sameTarget && !holdingModifier)
                this._sendPaste();
            return GLib.SOURCE_REMOVE;
        });
    }

    _sendPaste() {
        const backend = global.stage.context?.get_backend() ?? Clutter.get_default_backend();
        this._keyboard ??= backend.get_default_seat().create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
        const time = GLib.get_monotonic_time();
        const {PRESSED, RELEASED} = Clutter.KeyState;
        const control = Clutter.KEY_Control_L;
        const shift = Clutter.KEY_Shift_L;
        this._keyboard.notify_keyval(time, control, PRESSED);
        if (this._terminal)
            this._keyboard.notify_keyval(time, shift, PRESSED);
        this._keyboard.notify_keyval(time, Clutter.KEY_v, PRESSED);
        this._keyboard.notify_keyval(time, Clutter.KEY_v, RELEASED);
        if (this._terminal)
            this._keyboard.notify_keyval(time, shift, RELEASED);
        this._keyboard.notify_keyval(time, control, RELEASED);
    }

    _cancelPaste() {
        if (this._pasteSource) {
            GLib.source_remove(this._pasteSource);
            this._pasteSource = 0;
        }
    }

    destroy() {
        this._cancelPaste();
        this._menu.destroy();
        this._anchor.destroy();
        this._keyboard?.run_dispose();
    }
}

const PanelIndicator = GObject.registerClass(
    class PanelIndicator extends PanelMenu.Button {
        _init(uuid, openPreferences) {
            super._init(0, _("Clipboard Indicator"));

            this._history = new HistoryStore(uuid);

            this.menu.actor.add_style_class_name("panelmenu-button");

            this._buildIcon();
            this._buildMenu();
            this.menu.addAction(_("Settings"), openPreferences);

            this._clipboard = new ClipboardManager();
            this._clipboardChangedId = this._clipboard.connect("changed", (_, copied) => {
                const copyInfo = copied ? getCopyInfo() : null;
                this._setCurrentMenuItem(null);
                this._clipboard.getEntry(entry => {
                    if (!entry)
                        return;
                    if (copyInfo)
                        this._onClipboardChanged(entry, copyInfo);
                    else
                        this._setCurrentMenuItem(this._findMenuItem(entry));
                });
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
            this._pasteHistory = new PasteHistory(entry => this._restoreEntry(entry));
        }

        destroy() {
            this._pasteHistory.destroy();
            this._clipboard.disconnect(this._clipboardChangedId);
            this._clipboard.destroy();

            super.destroy();
        }

        openPasteHistory() {
            this.menu.close();
            const rows = this._historyMenuSection.section._getMenuItems();
            this._pasteHistory.open(rows.map(row => row.entry));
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
                if (open)
                    this._historyMenuSection.adjustment.value = 0;
            });
        }

        _saveHistory() {
            const entries = this._historyMenuSection.section._getMenuItems().map(item => item.entry);
            this._history.save(entries);
        }

        _createMenuItem(entry) {
            const menuItem = createHistoryRow(entry);
            menuItem.connect("activate", () => {
                this.menu.close();
                this._restoreEntry(entry);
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
                y_align: Clutter.ActorAlign.CENTER,
            });
            boxLayout.add_child(deleteButton);
            menuItem.add_child(boxLayout);

            return menuItem;
        }

        _restoreEntry(entry) {
            try {
                this._clipboard.setEntry(entry);
            } catch (error) {
                logError(error, "Could not restore clipboard item");
                Main.notifyError(_("Clipboard Indicator"), _("Could not restore the clipboard item"));
                return false;
            }
            this._onClipboardChanged(entry);
            return true;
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

        _onClipboardChanged(entry, copyInfo) {
            const section = this._historyMenuSection.section;
            let item = this._findMenuItem(entry);
            if (item && item === section.firstMenuItem && !copyInfo) {
                this._setCurrentMenuItem(item);
                return;
            }
            if (item) {
                if (copyInfo) {
                    Object.assign(item.entry, copyInfo);
                    updateCopyInfoLabel(item);
                }
                section.moveMenuItem(item, 0);
            } else {
                const oldItems = section._getMenuItems().slice(historySize - 1);
                const newEntry = {...entry, ...copyInfo};
                const storedEntry = newEntry.mimeType ? this._history.saveImage(newEntry) : newEntry;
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
        this._settings = this.getSettings();
        this._indicator = new PanelIndicator(this.uuid, () => this.openPreferences());
        Main.panel.addToStatusArea(this.uuid, this._indicator);
        Main.wm.addKeybinding(shortcutKey, this._settings, Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
            Shell.ActionMode.NORMAL, () => this._indicator.openPasteHistory());
    }

    disable() {
        Main.wm.removeKeybinding(shortcutKey);
        this._indicator?.destroy();
        this._indicator = null;
        this._settings = null;
    }
}
