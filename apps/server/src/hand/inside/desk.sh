#!/bin/bash
# Runs a command on the desktop's own session bus, with the programs' accessibility switched on:
# through it a program says which buttons, fields and menus it shows.
export DISPLAY="${DISPLAY:-:99}" HOME=/home/gem
export QT_ACCESSIBILITY=1 QT_LINUX_ACCESSIBILITY_ALWAYS_ON=1 GTK_MODULES=gail:atk-bridge NO_AT_BRIDGE=0
export DBUS_SESSION_BUS_ADDRESS="${DBUS_SESSION_BUS_ADDRESS:-unix:path=/run/user/$(id -u)/bus}"
bus=/run/user/$(id -u)/dbus-session-bus
[ -S "$bus" ] && export DBUS_SESSION_BUS_ADDRESS="unix:path=$bus"
# Programs started by a script, by an icon or by the bot must all meet on one bus: its address
# stands on the screen itself, where every toolkit looks first.
at=$(gdbus call --session --dest org.a11y.Bus --object-path /org/a11y/bus --method org.a11y.Bus.GetAddress 2>/dev/null | sed "s/^('//; s/',)$//")
[ -n "$at" ] && xprop -root -f AT_SPI_BUS 8s -set AT_SPI_BUS "$at"
exec "$@"
