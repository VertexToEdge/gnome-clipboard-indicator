import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk?version=4.0';
import Gtk from 'gi://Gtk?version=4.0';

import {ExtensionPreferences, gettext as _} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

const shortcutKey = "open-paste-history";
const primaryModifiers = Gdk.ModifierType.CONTROL_MASK | Gdk.ModifierType.ALT_MASK |
    Gdk.ModifierType.SUPER_MASK | Gdk.ModifierType.META_MASK;
const pasteModifiers = Gdk.ModifierType.CONTROL_MASK | Gdk.ModifierType.SHIFT_MASK;

export default class ClipboardIndicatorPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        const page = new Adw.PreferencesPage({title: _("Clipboard Indicator")});
        const group = new Adw.PreferencesGroup({title: _("Keyboard Shortcuts")});
        const row = new Adw.ActionRow({title: _("Open Paste History")});
        const label = new Gtk.ShortcutLabel({disabled_text: _("Disabled"), valign: Gtk.Align.CENTER});
        const edit = new Gtk.Button({label: _("Change…"), valign: Gtk.Align.CENTER});
        const reset = new Gtk.Button({
            icon_name: "edit-undo-symbolic",
            tooltip_text: _("Restore default shortcut"),
            valign: Gtk.Align.CENTER,
        });
        let recording = false;

        const update = () => {
            label.accelerator = settings.get_strv(shortcutKey)[0] ?? "";
            reset.sensitive = !recording && settings.get_user_value(shortcutKey) !== null;
        };
        const record = active => {
            recording = active;
            row.subtitle = active ? _("Press a shortcut. Backspace disables it and Escape cancels.") : "";
            edit.label = active ? _("Cancel") : _("Change…");
            update();
        };
        const changedId = settings.connect(`changed::${shortcutKey}`, update);
        window.connect("close-request", () => {
            settings.disconnect(changedId);
            return false;
        });
        update();

        edit.connect("clicked", () => record(!recording));
        reset.connect("clicked", () => settings.reset(shortcutKey));
        row.add_suffix(label);
        row.add_suffix(edit);
        row.add_suffix(reset);
        row.activatable_widget = edit;
        group.add(row);
        page.add(group);
        window.add(page);

        const keys = new Gtk.EventControllerKey({propagation_phase: Gtk.PropagationPhase.CAPTURE});
        keys.connect("key-pressed", (controller, keyval, _keycode, state) => {
            if (!recording)
                return false;
            if (controller.get_current_event()?.is_modifier())
                return true;

            const modifiers = state & Gtk.accelerator_get_default_mod_mask();
            if (!modifiers && keyval === Gdk.KEY_Escape) {
                record(false);
                return true;
            }
            if (!modifiers && keyval === Gdk.KEY_BackSpace) {
                settings.set_strv(shortcutKey, []);
                record(false);
                return true;
            }

            const key = Gdk.keyval_to_lower(keyval);
            if (!Gtk.accelerator_valid(key, modifiers) || !(modifiers & primaryModifiers)) {
                row.subtitle = _("Use a combination with Ctrl, Alt, or Super.");
                return true;
            }
            if (key === Gdk.KEY_v && (modifiers & ~pasteModifiers) === 0) {
                row.subtitle = _("Choose a different shortcut so the app can still receive its paste shortcut.");
                return true;
            }

            settings.set_strv(shortcutKey, [Gtk.accelerator_name(key, modifiers)]);
            record(false);
            return true;
        });
        window.add_controller(keys);
    }
}
