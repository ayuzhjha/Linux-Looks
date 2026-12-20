import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import St from 'gi://St';

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTH_NAMES = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December',
];
const DAY_NAMES = [
    'Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday',
];

const FILTERS = [
    {id: 'all', label: 'All'},
    {id: 'apps', label: 'Apps'},
    {id: 'system', label: 'System'},
    {id: 'updates', label: 'Updates'},
];

const FORECAST_SAMPLE = [
    {offset: 0, icon: 'icon-sun.svg', temp: '77°'},
    {offset: 1, icon: 'icon-partly-cloudy.svg', temp: '76°'},
    {offset: 2, icon: 'icon-cloud.svg', temp: '74°'},
    {offset: 3, icon: 'icon-moon-night.svg', temp: '70°'},
    {offset: 4, icon: 'icon-moon-night.svg', temp: '68°'},
];

function assetUri(extensionDir, filename) {
    return extensionDir.get_child('assets').get_child(filename).get_uri();
}

function assetIcon(extensionDir, filename) {
    return Gio.FileIcon.new(extensionDir.get_child('assets').get_child(filename));
}

function bgSvgStyle(extensionDir, filename) {
    return `background-image: url("${assetUri(extensionDir, filename)}"); background-size: 100% 100%; background-repeat: no-repeat;`;
}

/**
 * Full Liquid Glass Notification Panel view matching the two-column mockup.
 */
export const LiquidGlassNotificationView = GObject.registerClass(
class LiquidGlassNotificationView extends St.BoxLayout {
    _init({extensionDir, service, onCloseMenu}) {
        super._init({
            style_class: 'lgnp-root',
            vertical: false,
            x_expand: true,
        });

        this._extensionDir = extensionDir;
        this._service = service;
        this._onCloseMenu = onCloseMenu;
        this._activeFilter = 'all';

        const now = new Date();
        this._viewYear = now.getFullYear();
        this._viewMonth = now.getMonth();
        this._selectedKey = `${now.getFullYear()}-${now.getMonth()}-${now.getDate()}`;
        this._filterButtons = new Map();

        this.set_style(bgSvgStyle(extensionDir, 'panel-bg.svg'));
        this.set_pivot_point(0.5, 0.0);

        this._buildLeftColumn();
        this._buildRightColumn();

        this.refreshAll();
    }

    _buildLeftColumn() {
        const left = new St.BoxLayout({
            style_class: 'lgnp-left-col',
            vertical: true,
            x_expand: true,
            y_expand: true,
        });

        // Header
        const header = new St.BoxLayout({
            style_class: 'lgnp-header',
            vertical: false,
            y_align: Clutter.ActorAlign.CENTER,
        });
        header.add_child(new St.Icon({
            gicon: assetIcon(this._extensionDir, 'icon-bell.svg'),
            icon_size: 32,
            style_class: 'lgnp-header-icon',
            y_align: Clutter.ActorAlign.CENTER,
        }));
        const titleCol = new St.BoxLayout({
            vertical: true,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            style_class: 'lgnp-header-text',
        });
        titleCol.add_child(new St.Label({
            text: 'Notifications',
            style_class: 'lgnp-title',
        }));
        titleCol.add_child(new St.Label({
            text: 'Stay updated, stay in control',
            style_class: 'lgnp-subtitle',
        }));
        header.add_child(titleCol);
        left.add_child(header);

        // Filter tabs + settings gear
        const tabRow = new St.BoxLayout({
            style_class: 'lgnp-tab-row',
            vertical: false,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        const tabPill = new St.BoxLayout({
            style_class: 'lgnp-tab-bar',
            vertical: false,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        for (const f of FILTERS) {
            const btn = new St.Button({
                style_class: f.id === this._activeFilter ? 'lgnp-tab-btn active' : 'lgnp-tab-btn',
                label: f.label,
                x_expand: true,
                can_focus: true,
            });
            btn.connect('clicked', () => {
                if (this._activeFilter === f.id) return;
                this._activeFilter = f.id;
                this._updateFilterTabs();
                this.refreshNotifications(true);
            });
            this._filterButtons.set(f.id, btn);
            tabPill.add_child(btn);
        }
        tabRow.add_child(tabPill);

        const settingsBtn = new St.Button({
            style_class: 'lgnp-circle-btn lgnp-settings-btn',
            child: new St.Icon({
                gicon: assetIcon(this._extensionDir, 'icon-settings.svg'),
                icon_size: 18,
            }),
            accessible_name: 'Notification Settings',
            can_focus: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        settingsBtn.connect('clicked', () => {
            this._onCloseMenu?.();
            this._service.openNotificationSettings();
        });
        tabRow.add_child(settingsBtn);
        left.add_child(tabRow);

        // Scrollable notifications area
        this._scrollView = new St.ScrollView({
            style_class: 'lgnp-scroll',
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            x_expand: true,
            y_expand: true,
        });
        this._listBox = new St.BoxLayout({
            style_class: 'lgnp-notif-list',
            vertical: true,
            x_expand: true,
            y_expand: true,
        });
        this._scrollView.set_child(this._listBox);
        left.add_child(this._scrollView);

        // Bottom pill bar: Do Not Disturb | Clear All
        const footerBar = new St.BoxLayout({
            style_class: 'lgnp-footer-bar',
            vertical: false,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        const dndBtn = new St.Button({
            style_class: 'lgnp-footer-section',
            x_expand: true,
            can_focus: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        const dndBox = new St.BoxLayout({
            style_class: 'lgnp-dnd-box',
            vertical: false,
            y_align: Clutter.ActorAlign.CENTER,
        });
        dndBox.add_child(new St.Icon({
            gicon: assetIcon(this._extensionDir, 'icon-moon.svg'),
            icon_size: 18,
            style_class: 'lgnp-footer-icon',
        }));
        dndBox.add_child(new St.Label({
            text: 'Do Not Disturb',
            style_class: 'lgnp-footer-label',
        }));

        // Gliding toggle switch
        this._dndTrack = new St.Widget({
            style_class: 'lgnp-switch-track',
            layout_manager: new Clutter.FixedLayout(),
            width: 44,
            height: 24,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._dndKnob = new St.Widget({
            style_class: 'lgnp-switch-knob',
            width: 18,
            height: 18,
            x: 3,
            y: 3,
        });
        this._dndTrack.add_child(this._dndKnob);
        dndBox.add_child(this._dndTrack);
        dndBtn.set_child(dndBox);
        dndBtn.connect('clicked', () => this._service.toggleDoNotDisturb());
        footerBar.add_child(dndBtn);

        // Subtle divider
        footerBar.add_child(new St.Widget({
            style_class: 'lgnp-footer-divider',
            width: 1,
            height: 22,
            y_align: Clutter.ActorAlign.CENTER,
        }));

        const clearBtn = new St.Button({
            style_class: 'lgnp-footer-section lgnp-clear-btn',
            x_expand: true,
            can_focus: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        const clearBox = new St.BoxLayout({
            style_class: 'lgnp-clear-box',
            vertical: false,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        clearBox.add_child(new St.Icon({
            gicon: assetIcon(this._extensionDir, 'icon-trash.svg'),
            icon_size: 17,
            style_class: 'lgnp-footer-icon',
        }));
        clearBox.add_child(new St.Label({
            text: 'Clear All',
            style_class: 'lgnp-footer-label muted',
        }));
        clearBtn.set_child(clearBox);
        clearBtn.connect('clicked', () => this._clearAllAnimated());
        footerBar.add_child(clearBtn);

        left.add_child(footerBar);
        this.add_child(left);
    }

    _buildRightColumn() {
        const right = new St.BoxLayout({
            style_class: 'lgnp-right-col',
            vertical: true,
            y_expand: true,
        });

        // Date header row
        const dateHeader = new St.BoxLayout({
            style_class: 'lgnp-date-header',
            vertical: false,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        const prevDayBtn = new St.Button({
            style_class: 'lgnp-nav-btn',
            child: new St.Icon({
                gicon: assetIcon(this._extensionDir, 'icon-chevron-left.svg'),
                icon_size: 16,
            }),
            can_focus: true,
        });
        prevDayBtn.connect('clicked', () => this._shiftMonth(-1));

        const dateText = new St.BoxLayout({
            vertical: true,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            style_class: 'lgnp-date-text',
        });
        this._weekdayLabel = new St.Label({
            text: '',
            style_class: 'lgnp-weekday-label',
        });
        this._fullDateLabel = new St.Label({
            text: '',
            style_class: 'lgnp-date-title',
        });
        dateText.add_child(this._weekdayLabel);
        dateText.add_child(this._fullDateLabel);

        const nextDayBtn = new St.Button({
            style_class: 'lgnp-nav-btn',
            child: new St.Icon({
                gicon: assetIcon(this._extensionDir, 'icon-chevron-right.svg'),
                icon_size: 16,
            }),
            can_focus: true,
        });
        nextDayBtn.connect('clicked', () => this._shiftMonth(1));

        dateHeader.add_child(prevDayBtn);
        dateHeader.add_child(dateText);
        dateHeader.add_child(nextDayBtn);
        right.add_child(dateHeader);

        // Calendar Glass Card
        const calCard = new St.BoxLayout({
            style_class: 'lgnp-widget-card lgnp-cal-card',
            vertical: true,
            x_expand: true,
        });
        calCard.set_style(bgSvgStyle(this._extensionDir, 'widget-card.svg'));

        const calNav = new St.BoxLayout({
            style_class: 'lgnp-cal-nav',
            vertical: false,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        const calPrev = new St.Button({
            style_class: 'lgnp-nav-btn small',
            child: new St.Icon({
                gicon: assetIcon(this._extensionDir, 'icon-chevron-left.svg'),
                icon_size: 15,
            }),
            can_focus: true,
        });
        calPrev.connect('clicked', () => this._shiftMonth(-1));

        this._monthLabel = new St.Label({
            text: '',
            style_class: 'lgnp-cal-month',
            x_expand: true,
            x_align: Clutter.ActorAlign.CENTER,
        });

        const calNext = new St.Button({
            style_class: 'lgnp-nav-btn small',
            child: new St.Icon({
                gicon: assetIcon(this._extensionDir, 'icon-chevron-right.svg'),
                icon_size: 15,
            }),
            can_focus: true,
        });
        calNext.connect('clicked', () => this._shiftMonth(1));

        calNav.add_child(calPrev);
        calNav.add_child(this._monthLabel);
        calNav.add_child(calNext);
        calCard.add_child(calNav);

        // Weekday row (homogeneous Clutter.BoxLayout)
        const weekRow = new St.Widget({
            style_class: 'lgnp-cal-weekdays',
            layout_manager: new Clutter.BoxLayout({
                orientation: Clutter.Orientation.HORIZONTAL,
                homogeneous: true,
            }),
            x_expand: true,
        });
        for (const dayName of WEEKDAYS) {
            weekRow.add_child(new St.Label({
                text: dayName,
                style_class: 'lgnp-cal-weekday',
                x_align: Clutter.ActorAlign.CENTER,
            }));
        }
        calCard.add_child(weekRow);

        this._calGridBox = new St.BoxLayout({
            style_class: 'lgnp-cal-grid',
            vertical: true,
            x_expand: true,
        });
        calCard.add_child(this._calGridBox);
        right.add_child(calCard);

        // Today Card
        const todayCard = new St.Button({
            style_class: 'lgnp-widget-card lgnp-small-card',
            x_expand: true,
            can_focus: true,
        });
        todayCard.set_style(bgSvgStyle(this._extensionDir, 'widget-card.svg'));
        const todayInner = new St.BoxLayout({
            vertical: false,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            style_class: 'lgnp-small-card-inner',
        });
        todayInner.add_child(new St.Icon({
            gicon: assetIcon(this._extensionDir, 'icon-calendar.svg'),
            icon_size: 19,
            style_class: 'lgnp-widget-icon',
        }));
        const todayText = new St.BoxLayout({
            vertical: true,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        todayText.add_child(new St.Label({
            text: 'Today',
            style_class: 'lgnp-widget-title',
        }));
        todayText.add_child(new St.Label({
            text: 'No Events',
            style_class: 'lgnp-widget-subtitle',
        }));
        todayInner.add_child(todayText);
        todayInner.add_child(new St.Icon({
            gicon: assetIcon(this._extensionDir, 'icon-chevron-right.svg'),
            icon_size: 16,
        }));
        todayCard.set_child(todayInner);
        todayCard.connect('clicked', () => {
            this._onCloseMenu?.();
            this._service.openCalendar();
        });
        right.add_child(todayCard);

        // World Clocks Card
        const clockCard = new St.Button({
            style_class: 'lgnp-widget-card lgnp-small-card',
            x_expand: true,
            can_focus: true,
        });
        clockCard.set_style(bgSvgStyle(this._extensionDir, 'widget-card.svg'));
        const clockInner = new St.BoxLayout({
            vertical: false,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            style_class: 'lgnp-small-card-inner',
        });
        clockInner.add_child(new St.Icon({
            gicon: assetIcon(this._extensionDir, 'icon-globe.svg'),
            icon_size: 19,
            style_class: 'lgnp-widget-icon',
        }));
        clockInner.add_child(new St.Label({
            text: 'World Clocks',
            style_class: 'lgnp-widget-title',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        }));
        this._clockMetaLabel = new St.Label({
            text: 'Add Cities…',
            style_class: 'lgnp-accent-link',
            y_align: Clutter.ActorAlign.CENTER,
        });
        clockInner.add_child(this._clockMetaLabel);
        const plusBadge = new St.Bin({
            style_class: 'lgnp-plus-badge',
            child: new St.Icon({
                gicon: assetIcon(this._extensionDir, 'icon-plus.svg'),
                icon_size: 14,
            }),
            y_align: Clutter.ActorAlign.CENTER,
        });
        clockInner.add_child(plusBadge);
        clockCard.set_child(clockInner);
        clockCard.connect('clicked', () => {
            this._onCloseMenu?.();
            this._service.openClocks();
        });
        right.add_child(clockCard);

        // Weather Card
        const weatherCard = new St.Button({
            style_class: 'lgnp-widget-card lgnp-weather-card',
            x_expand: true,
            can_focus: true,
        });
        weatherCard.set_style(bgSvgStyle(this._extensionDir, 'weather-card.svg'));
        const weatherBox = new St.BoxLayout({
            vertical: true,
            x_expand: true,
            style_class: 'lgnp-weather-inner',
        });
        const wHeader = new St.BoxLayout({
            vertical: false,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            style_class: 'lgnp-weather-header',
        });
        wHeader.add_child(new St.Icon({
            gicon: assetIcon(this._extensionDir, 'icon-cloud.svg'),
            icon_size: 20,
            style_class: 'lgnp-widget-icon',
        }));
        wHeader.add_child(new St.Label({
            text: 'Weather',
            style_class: 'lgnp-widget-title',
            x_expand: true,
        }));
        const locBox = new St.BoxLayout({
            vertical: false,
            y_align: Clutter.ActorAlign.CENTER,
            style_class: 'lgnp-weather-loc',
        });
        locBox.add_child(new St.Icon({
            gicon: assetIcon(this._extensionDir, 'icon-pin.svg'),
            icon_size: 13,
        }));
        this._weatherCityLabel = new St.Label({
            text: 'Bhubaneswar',
            style_class: 'lgnp-weather-city',
        });
        locBox.add_child(this._weatherCityLabel);
        wHeader.add_child(locBox);
        weatherBox.add_child(wHeader);

        this._weatherStrip = new St.Widget({
            style_class: 'lgnp-weather-strip',
            layout_manager: new Clutter.BoxLayout({
                orientation: Clutter.Orientation.HORIZONTAL,
                homogeneous: true,
            }),
            x_expand: true,
        });
        weatherBox.add_child(this._weatherStrip);

        weatherCard.set_child(weatherBox);
        weatherCard.connect('clicked', () => {
            this._onCloseMenu?.();
            this._service.openWeather();
        });
        right.add_child(weatherCard);

        this.add_child(right);
    }

    // ── Animations ──────────────────────────────────────────────────────────────

    playEnterAnimation() {
        this.remove_all_transitions();
        this.opacity = 0;
        this.translation_y = -16;
        this.scale_x = 0.97;
        this.scale_y = 0.97;
        this.ease({
            opacity: 255,
            translation_y: 0,
            scale_x: 1.0,
            scale_y: 1.0,
            duration: 240,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
        });
    }

    playExitAnimation() {
        this.remove_all_transitions();
        this.ease({
            opacity: 0,
            translation_y: -10,
            scale_x: 0.98,
            scale_y: 0.98,
            duration: 160,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
    }

    // ── Refresh helpers ─────────────────────────────────────────────────────────

    refreshAll() {
        this._updateDateHeader();
        this._updateCalendar(0);
        this.refreshDnd(false);
        this.refreshNotifications(false);
        this.refreshClocks();
        this.refreshWeather();
    }

    refreshTopic(topic) {
        switch (topic) {
        case 'notifications':
            this.refreshNotifications(true);
            break;
        case 'dnd':
            this.refreshDnd(true);
            break;
        case 'clocks':
            this.refreshClocks();
            break;
        case 'weather':
            this.refreshWeather();
            break;
        default:
            this.refreshAll();
        }
    }

    _updateFilterTabs() {
        for (const [id, btn] of this._filterButtons.entries()) {
            if (id === this._activeFilter) btn.add_style_class_name('active');
            else btn.remove_style_class_name('active');
        }
    }

    refreshDnd(animate = true) {
        const enabled = this._service.getDoNotDisturb();
        if (enabled) this._dndTrack.add_style_class_name('active');
        else this._dndTrack.remove_style_class_name('active');

        const targetX = enabled ? 23 : 3;
        this._dndKnob.remove_all_transitions();
        if (animate) {
            this._dndKnob.ease({
                translation_x: targetX - 3,
                duration: 180,
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            });
        } else {
            this._dndKnob.translation_x = targetX - 3;
        }
    }

    refreshNotifications(animate = false) {
        this._listBox.destroy_all_children();
        const items = this._service.getNotifications(this._activeFilter);

        if (items.length === 0) {
            const empty = new St.BoxLayout({
                style_class: 'lgnp-empty-state',
                vertical: true,
                x_expand: true,
                y_expand: true,
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
            });
            empty.add_child(new St.Icon({
                gicon: assetIcon(this._extensionDir, 'empty-bell.svg'),
                icon_size: 158,
                style_class: 'lgnp-empty-bell',
                x_align: Clutter.ActorAlign.CENTER,
            }));
            empty.add_child(new St.Label({
                text: 'No Notifications',
                style_class: 'lgnp-empty-title',
                x_align: Clutter.ActorAlign.CENTER,
            }));
            empty.add_child(new St.Label({
                text: "You're all caught up! 🎉",
                style_class: 'lgnp-empty-subtitle',
                x_align: Clutter.ActorAlign.CENTER,
            }));
            this._listBox.add_child(empty);
            if (animate) {
                empty.opacity = 0;
                empty.ease({
                    opacity: 255,
                    duration: 200,
                    mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                });
            }
            return;
        }

        items.forEach((item, idx) => {
            const card = this._makeNotificationCard(item);
            this._listBox.add_child(card);
            if (animate) {
                card.opacity = 0;
                card.translation_x = -14;
                card.ease({
                    opacity: 255,
                    translation_x: 0,
                    duration: 200,
                    delay: Math.min(idx * 25, 120),
                    mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                });
            }
        });
    }

    _makeNotificationCard(item) {
        const card = new St.BoxLayout({
            style_class: 'lgnp-notif-card',
            vertical: false,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        const iconWell = new St.Bin({
            style_class: 'lgnp-notif-icon-well',
            y_align: Clutter.ActorAlign.START,
            child: new St.Icon({
                gicon: item.gicon || assetIcon(this._extensionDir, 'icon-bell.svg'),
                icon_size: 20,
            }),
        });

        const bodyCol = new St.BoxLayout({
            vertical: true,
            x_expand: true,
            style_class: 'lgnp-notif-body-col',
        });
        const topRow = new St.BoxLayout({
            vertical: false,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        const titleLbl = new St.Label({
            text: item.title,
            style_class: 'lgnp-notif-title',
            x_expand: true,
        });
        titleLbl.clutter_text.ellipsize = 3;
        topRow.add_child(titleLbl);
        topRow.add_child(new St.Label({
            text: item.timeLabel,
            style_class: 'lgnp-notif-time',
        }));
        bodyCol.add_child(topRow);

        if (item.body) {
            const bodyLbl = new St.Label({
                text: item.body,
                style_class: 'lgnp-notif-body',
            });
            bodyLbl.clutter_text.line_wrap = true;
            bodyLbl.clutter_text.ellipsize = 3;
            bodyCol.add_child(bodyLbl);
        }

        const inner = new St.BoxLayout({
            vertical: false,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            style_class: 'lgnp-notif-inner',
        });
        inner.add_child(iconWell);
        inner.add_child(bodyCol);

        const mainBtn = new St.Button({
            style_class: 'lgnp-notif-main-btn',
            child: inner,
            x_expand: true,
            can_focus: true,
        });
        mainBtn.connect('clicked', () => {
            this._onCloseMenu?.();
            this._service.activateNotification(item);
        });
        card.add_child(mainBtn);

        const closeBtn = new St.Button({
            style_class: 'lgnp-notif-close-btn',
            child: new St.Icon({
                gicon: assetIcon(this._extensionDir, 'icon-close.svg'),
                icon_size: 13,
            }),
            can_focus: true,
            y_align: Clutter.ActorAlign.START,
        });
        closeBtn.connect('clicked', () => {
            card.ease({
                opacity: 0,
                translation_x: 34,
                duration: 160,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                onComplete: () => this._service.dismissNotification(item),
            });
        });
        card.add_child(closeBtn);

        return card;
    }

    _clearAllAnimated() {
        const children = this._listBox.get_children();
        if (children.length === 0) return;
        children.forEach((child, idx) => {
            child.ease({
                opacity: 0,
                translation_x: 28,
                duration: 160,
                delay: Math.min(idx * 20, 100),
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });
        });
        this._service.clearAll(this._activeFilter);
    }

    _updateDateHeader() {
        const now = new Date();
        this._weekdayLabel.text = DAY_NAMES[now.getDay()];
        this._fullDateLabel.text =
            `${MONTH_NAMES[now.getMonth()]} ${now.getDate()}, ${now.getFullYear()}`;
    }

    _shiftMonth(delta) {
        this._viewMonth += delta;
        if (this._viewMonth < 0) {
            this._viewMonth = 11;
            this._viewYear -= 1;
        } else if (this._viewMonth > 11) {
            this._viewMonth = 0;
            this._viewYear += 1;
        }
        this._updateCalendar(delta);
    }

    _updateCalendar(slideDir = 0) {
        this._monthLabel.text = MONTH_NAMES[this._viewMonth];
        this._calGridBox.destroy_all_children();

        const today = new Date();
        const firstDay = new Date(this._viewYear, this._viewMonth, 1).getDay();
        const daysInMonth = new Date(this._viewYear, this._viewMonth + 1, 0).getDate();
        const prevMonthDays = new Date(this._viewYear, this._viewMonth, 0).getDate();

        const cells = [];
        for (let i = firstDay - 1; i >= 0; i--) {
            cells.push({day: prevMonthDays - i, inMonth: false, key: ''});
        }
        for (let d = 1; d <= daysInMonth; d++) {
            const key = `${this._viewYear}-${this._viewMonth}-${d}`;
            const isToday =
                d === today.getDate() &&
                this._viewMonth === today.getMonth() &&
                this._viewYear === today.getFullYear();
            cells.push({day: d, inMonth: true, isToday, key});
        }
        let nextDay = 1;
        while (cells.length % 7 !== 0 || cells.length < 42) {
            cells.push({day: nextDay++, inMonth: false, key: ''});
        }

        for (let r = 0; r < cells.length; r += 7) {
            const row = new St.Widget({
                style_class: 'lgnp-cal-row',
                layout_manager: new Clutter.BoxLayout({
                    orientation: Clutter.Orientation.HORIZONTAL,
                    homogeneous: true,
                }),
                x_expand: true,
            });
            for (let c = 0; c < 7; c++) {
                const cell = cells[r + c];
                let cls = 'lgnp-cal-day';
                if (!cell.inMonth) cls += ' muted';
                if (cell.isToday) cls += ' today';
                else if (cell.inMonth && cell.key === this._selectedKey) cls += ' selected';

                const btn = new St.Button({
                    style_class: cls,
                    label: String(cell.day),
                    can_focus: cell.inMonth,
                    x_align: Clutter.ActorAlign.CENTER,
                    y_align: Clutter.ActorAlign.CENTER,
                });
                if (cell.inMonth) {
                    btn.connect('clicked', () => {
                        this._selectedKey = cell.key;
                        this._updateCalendar(0);
                    });
                }
                row.add_child(btn);
            }
            this._calGridBox.add_child(row);
        }

        if (slideDir !== 0) {
            this._calGridBox.remove_all_transitions();
            this._calGridBox.opacity = 0;
            this._calGridBox.translation_x = slideDir > 0 ? 14 : -14;
            this._calGridBox.ease({
                opacity: 255,
                translation_x: 0,
                duration: 180,
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            });
        }
    }

    refreshClocks() {
        const clocks = this._service.getWorldClocks();
        if (clocks.length === 0) {
            this._clockMetaLabel.text = 'Add Cities…';
        } else {
            this._clockMetaLabel.text = clocks.map(c => c.label).join(' · ');
        }
    }

    refreshWeather() {
        this._weatherCityLabel.text = this._service.getWeatherLocationName();
        this._weatherStrip.destroy_all_children();

        const now = new Date();
        const baseHour = now.getHours();
        for (const slot of FORECAST_SAMPLE) {
            const h = (baseHour + slot.offset) % 24;
            const label = `${String(h).padStart(2, '0')}:30`;
            const col = new St.BoxLayout({
                style_class: 'lgnp-weather-slot',
                vertical: true,
                x_align: Clutter.ActorAlign.CENTER,
            });
            col.add_child(new St.Label({
                text: label,
                style_class: 'lgnp-weather-time',
                x_align: Clutter.ActorAlign.CENTER,
            }));
            col.add_child(new St.Icon({
                gicon: assetIcon(this._extensionDir, slot.icon),
                icon_size: 26,
                style_class: 'lgnp-weather-icon',
                x_align: Clutter.ActorAlign.CENTER,
            }));
            col.add_child(new St.Label({
                text: slot.temp,
                style_class: 'lgnp-weather-temp',
                x_align: Clutter.ActorAlign.CENTER,
            }));
            this._weatherStrip.add_child(col);
        }
    }
});
