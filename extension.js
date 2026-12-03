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

//custom splitter used to separate strings in database file
//if part of clipboard content could cause errors
const _splitter = "#+#-#+#";

const _historySize = 15;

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
                (...[, selectionType]) => {
                    if (selectionType === Meta.SelectionType.SELECTION_CLIPBOARD) {
                        this.emit("changed");
                    }
                }
            );
        }

        destroy() {
            this._readSerial++;
            this._selection.disconnect(this._selectionOwnerChangedId);
        }

        getText(callback) {
            const readSerial = ++this._readSerial;
            const mimeTypes = this._clipboard.get_mimetypes(
                St.ClipboardType.CLIPBOARD
            ) ?? [];
            const hasSensitiveMimeTypes = sensitiveMimeTypes.some(
                (sensitiveMimeType) => 
                     mimeTypes.includes(sensitiveMimeType)
            );
            if (hasSensitiveMimeTypes) {
                callback(null);
            } else {
                this._clipboard.get_text(St.ClipboardType.CLIPBOARD, (...[, text]) => {
                    if (readSerial === this._readSerial) {
                        callback(text);
                    }
                });
            }
        }

        setText(text) {
            this._clipboard.set_text(St.ClipboardType.CLIPBOARD, text);
        }

        clear() {
            this._readSerial++;
            this._clipboard.set_content(
                St.ClipboardType.CLIPBOARD,
                "",
                new GLib.Bytes(null)
            );
        }
    }
);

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

            const cacheDir = Gio.File.new_for_path(GLib.get_user_cache_dir());
            this._cacheFile = cacheDir.resolve_relative_path(`${uuid}/database`);
            // The GNOME 45 port used Extension.uuid before an instance existed.
            const legacyCache = cacheDir.resolve_relative_path("undefined/database");
            if (!this._cacheFile.query_exists(null) && legacyCache.query_exists(null)) {
                this._cacheFile = legacyCache;
            }

            this.menu.actor.add_style_class_name("panelmenu-button");

            this._buildIcon();
            this._buildMenu();

            this._clipboard = new ClipboardManager();
            this._clipboardChangedId = this._clipboard.connect("changed", () => {
                this._clipboard.getText((text) => {
                    this._onClipboardTextChanged(text);
                });
            });

            this._loadHistory();
            this._updateUi();
            this._clipboard.getText((text) => {
                const currentText = text?.trim();
                const menuItems = this._historyMenuSection.section._getMenuItems();
                this._setCurrentMenuItem(menuItems.find(item => item.text === currentText));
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

        _loadHistory() {
            try {
                const [, contents] = this._cacheFile.load_contents(null);
                const entries = new TextDecoder().decode(contents, {ignoreBOM: true}).split(_splitter);
                // The existing format stores entries oldest first, each followed by the delimiter.
                const history = entries.slice(0, -1).filter(Boolean).slice(-_historySize);
                for (const text of history) {
                    this._historyMenuSection.section.addMenuItem(this._createMenuItem(text), 0);
                }
            } catch (error) {
                if (!error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND)) {
                    logError(error, "Could not load clipboard history");
                }
            }
        }

        _saveHistory() {
            try {
                const parent = this._cacheFile.get_parent();
                if (!parent.query_exists(null)) {
                    parent.make_directory_with_parents(null);
                }

                const history = this._historyMenuSection.section._getMenuItems()
                    .reverse()
                    .map(item => item.text + _splitter)
                    .join("");
                GLib.file_set_contents_full(
                    this._cacheFile.get_path(),
                    new TextEncoder().encode(history),
                    GLib.FileSetContentsFlags.CONSISTENT,
                    0o600
                );
            } catch (error) {
                logError(error, "Could not save clipboard history");
            }
        }

        _createMenuItem(text) {
            const menuItem = new PopupMenu.PopupMenuItem(text);
            menuItem.text = text;
            menuItem.label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            menuItem.connect("activate", () => {
                this.menu.close();
                this._clipboard.setText(menuItem.text);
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

        _onClipboardTextChanged(rawText) {
            const text = rawText?.trim();
            if (!text) {
                this._setCurrentMenuItem(null);
                return;
            }

            if (text.includes(_splitter)) {
                Main.notifyError(
                    _("Clipboard Indicator"),
                    _("Can't save clipboard item, illegal chars found '%s'").format(_splitter)
                );
                this._setCurrentMenuItem(null);
                return;
            }

            const section = this._historyMenuSection.section;
            const items = section._getMenuItems();
            let item = items.find(menuItem => menuItem.text === text);
            if (item) {
                section.moveMenuItem(item, 0);
            } else {
                item = this._createMenuItem(text);
                section.addMenuItem(item, 0);
                for (const oldItem of items.slice(_historySize - 1)) {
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
