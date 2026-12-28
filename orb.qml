import QtQuick 2.15

// VOID-X Lightweight Siri-Style Animated AI Orb (QML)
// Supports states: "idle" | "listening" | "thinking" | "speaking" | "paused" | "error"
Item {
    id: root
    width: 60
    height: 60

    property string orbState: "idle"
    property real audioLevel: 0.0   // 0.0 .. 1.0 audio-reactive amplitude
    property real phase: 0.0

    readonly property color primaryColor: {
        if (orbState === "listening") return "#22d3ee"   // cyan
        if (orbState === "thinking")  return "#a855f7"   // violet
        if (orbState === "speaking")  return "#34d399"   // emerald
        if (orbState === "paused")    return "#f59e0b"   // amber
        if (orbState === "error")     return "#ef4444"   // red
        return "#38bdf8"                                 // idle sky blue
    }

    readonly property color secondaryColor: {
        if (orbState === "listening") return "#3b82f6"
        if (orbState === "thinking")  return "#ec4899"
        if (orbState === "speaking")  return "#06b6d4"
        if (orbState === "paused")    return "#d97706"
        if (orbState === "error")     return "#b91c1c"
        return "#818cf8"
    }

    readonly property real speedMultiplier: {
        if (orbState === "thinking")  return 2.4
        if (orbState === "listening") return 1.8
        if (orbState === "speaking")  return 2.0
        if (orbState === "paused")    return 0.45
        return 0.9
    }

    readonly property real reactiveScale: {
        var base = 1.0 + 0.045 * Math.sin(phase)
        if (orbState === "listening" || orbState === "speaking") {
            return base + (Math.min(1.0, Math.max(0.0, audioLevel)) * 0.16)
        }
        if (orbState === "thinking") {
            return base + 0.04 * Math.sin(phase * 1.9)
        }
        return base
    }

    Timer {
        interval: 33  // ~30fps lightweight CPU/GPU footprint
        running: true
        repeat: true
        onTriggered: {
            root.phase = (root.phase + 0.08 * root.speedMultiplier) % (Math.PI * 20)
        }
    }

    // Outer ambient glow halo
    Rectangle {
        id: outerHalo
        anchors.centerIn: parent
        width: parent.width * 0.92 * root.reactiveScale
        height: width
        radius: width / 2
        color: root.primaryColor
        opacity: root.orbState === "idle" ? 0.20 : 0.36
        Behavior on color { ColorAnimation { duration: 280 } }
    }

    // Rotating dual-tone energy ring
    Rectangle {
        id: energyRing
        anchors.centerIn: parent
        width: parent.width * 0.78 * root.reactiveScale
        height: width
        radius: width / 2
        rotation: (root.phase * 28) % 360
        gradient: Gradient {
            GradientStop { position: 0.0; color: root.primaryColor }
            GradientStop { position: 0.5; color: root.secondaryColor }
            GradientStop { position: 1.0; color: Qt.rgba(0.07, 0.10, 0.20, 0.9) }
        }
        opacity: 0.92
    }

    // Deep obsidian inner core
    Rectangle {
        id: innerCore
        anchors.centerIn: parent
        width: parent.width * 0.58 * (1.0 + 0.025 * Math.cos(root.phase * 1.4))
        height: width
        radius: width / 2
        gradient: Gradient {
            GradientStop { position: 0.0; color: Qt.lighter(root.primaryColor, 1.35) }
            GradientStop { position: 0.45; color: root.secondaryColor }
            GradientStop { position: 1.0; color: "#0b1120" }
        }
        opacity: 0.95
    }

    // Orbiting specular highlight droplet
    Rectangle {
        width: parent.width * 0.18
        height: width * 0.65
        radius: width / 2
        color: "#e0f2fe"
        opacity: root.orbState === "thinking" ? 0.75 : 0.45
        x: (parent.width - width) / 2 + Math.cos(root.phase) * (parent.width * 0.16)
        y: (parent.height - height) / 2 + Math.sin(root.phase * 1.3) * (parent.height * 0.14) - 4
        rotation: Math.sin(root.phase) * 24
    }
}
