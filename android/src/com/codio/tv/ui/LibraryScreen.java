package com.codio.tv.ui;

import android.graphics.Canvas;
import android.view.KeyEvent;

/** Library: what the viewer saved or watched, by type. */
final class LibraryScreen extends Screen {
    private static final int NAV = 0, TYPES = 1, GRID = 2;
    /** The chips, from the shared core (see Menus): All, Movies, Shows filter; Calendar opens the Calendar. */
    private static final java.util.List<Menus.Item> CHIPS = new java.util.ArrayList<>();
    private static final float CHIPS_Y = 160, GRID_Y = 260;

    private final NavBar nav;
    private final Grid grid = new Grid(7, TvView.W - 2 * TvView.MARGIN, 36);
    private int zone = GRID, type = 0, typeFocus = 0;
    private final Smooth scroll = new Smooth(0.1f, 0.4f);

    LibraryScreen(TvView tv) {
        super(tv);
        nav = new NavBar(tv, NavBar.LIBRARY);
        if (CHIPS.isEmpty()) {
            for (Menus.Item it : Menus.list("libraryFilters")) {
                if (java.util.Arrays.asList("all", "movie", "series", "calendar").contains(it.id)) CHIPS.add(it);
            }
        }
        fill();
        grid.focusIn();
    }

    private void fill() {
        String keep = grid.focused() != null ? grid.focused().id : null;
        grid.items.clear();
        String id = type < CHIPS.size() ? CHIPS.get(type).id : "all";
        grid.items.addAll(tv.store.libraryItems(id.equals("all") ? null : id));
        grid.focus = 0;
        if (keep != null) for (int i = 0; i < grid.items.size(); i++) if (grid.items.get(i).id.equals(keep)) grid.focus = i;
        if (grid.items.isEmpty() && zone == GRID) zone = TYPES;
    }

    @Override
    void onShow() {
        nav.focus = nav.current;
        ReleaseCalendar.listen(calendarChanged);
        ReleaseCalendar.refresh(tv.store, false);
        fill();
    }

    @Override
    void onHide() {
        ReleaseCalendar.unlisten(calendarChanged);
    }

    private final Runnable calendarChanged = new Runnable() {
        @Override
        public void run() {
            tv.kick();
        }
    };

    @Override
    void dataChanged(boolean addonsChanged) {
        ReleaseCalendar.refresh(tv.store, false);
        fill();
    }

    @Override
    void draw(Canvas c, float dt) {
        c.drawColor(Theme.BG);
        scroll.to(zone == GRID && grid.row() > 0 ? grid.row() * grid.stepY - 150 : 0);
        float sy = step(scroll, dt);
        float x = TvView.MARGIN;
        for (int i = 0; i < CHIPS.size(); i++) {
            String label = CHIPS.get(i).label;
            if (CHIPS_Y - sy > -80) tv.drawChip(c, x, CHIPS_Y - sy, label, zone == TYPES && i == typeFocus, i == type);
            x += tv.chipWidth(label) + 14;
        }
        if (CHIPS_Y - sy > -80) c.drawText(tv.fit(ReleaseCalendar.nextLine(), tv.tSmall, TvView.W - TvView.MARGIN - x - 10), x + 10, CHIPS_Y - sy + 37, tv.tSmall);
        grid.draw(this, c, TvView.MARGIN, GRID_Y - sy, zone == GRID, dt);
        if (grid.items.isEmpty()) {
            c.drawText(tv.store.profileLoaded ? "Nothing here yet. Use “+ Library” on a movie or show to save it."
                    : "Loading your library…", TvView.MARGIN, 420, tv.tBody);
        }
        nav.draw(c, zone == NAV, sy > 0);
    }

    @Override
    boolean key(int k, KeyEvent e) {
        switch (zone) {
            case NAV:
                if (k == TvView.DOWN) {
                    zone = TYPES;
                    typeFocus = type;
                    return true;
                }
                return nav.key(k);
            case TYPES:
                if (k == TvView.LEFT && typeFocus > 0) typeFocus--;
                else if (k == TvView.RIGHT && typeFocus < CHIPS.size() - 1) typeFocus++;
                else if (k == TvView.UP) {
                    zone = NAV;
                    nav.focus = nav.current;
                } else if (k == TvView.DOWN && !grid.items.isEmpty()) {
                    zone = GRID;
                    grid.focusIn();
                }
                boolean calendar = typeFocus < CHIPS.size() && CHIPS.get(typeFocus).id.equals("calendar");
                if (k == TvView.OK && calendar) {
                    tv.push(new CalendarScreen(tv));
                    return true;
                }
                if ((k == TvView.LEFT || k == TvView.RIGHT || k == TvView.OK) && typeFocus != type && !calendar) {
                    type = typeFocus;
                    grid.focus = 0;
                    fill();
                    scroll.snap(0);
                }
                return true;
            case GRID:
            default:
                if (grid.open(tv, k)) return true;
                if (grid.move(k)) return true;
                if (k == TvView.UP) {
                    zone = TYPES;
                    typeFocus = type;
                }
                return true;
        }
    }

    @Override
    boolean back() {
        if (zone == GRID && grid.row() > 0) {
            grid.prev = -1;
            grid.focus = grid.focus % grid.cols;
            return true;
        }
        if (zone != NAV) {
            zone = NAV;
            nav.focus = nav.current;
            return true;
        }
        return false;
    }
}
