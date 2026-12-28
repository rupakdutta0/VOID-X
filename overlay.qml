import QtQuick 2.15

// VOID-X v4.0 Transparent Click-Through QML Screen Overlay (OpenSky-Hybrid)
// Renders:
// - Numbered UI Automation element badges (1..48)
// - Smart edge-clamped callout labels with pointer arrow
// - Target highlight boxes with optional caption
// Clears immediately on Emergency Stop (Ctrl+Alt+X), Esc, or TTL expiry.
Item {
    id: root
    anchors.fill: parent

    // Exposed models driven from Python OverlayController
    // badge: { number: int, x: real, y: real, role: string, label: string }
    property var badges: []
    // callout: { x: real, y: real, w: real, h: real, text: string, kind: "label"|"box" }
    property var callouts: []
    property color accentColor: "#38bdf8"
    property color badgeColor: "#0ea5e9"
    property bool overlayVisible: true

    visible: overlayVisible

    // Numbered UI Automation Badges
    Repeater {
        model: root.badges
        delegate: Rectangle {
            width: 28
            height: 28
            radius: 14
            x: Math.max(4, Math.min(root.width - width - 4, modelData.x - width / 2))
            y: Math.max(4, Math.min(root.height - height - 4, modelData.y - height / 2))
            color: "#0f172a"
            border.color: root.badgeColor
            border.width: 2
            opacity: 0.94

            Rectangle {
                anchors.fill: parent
                anchors.margins: -3
                radius: 17
                color: "transparent"
                border.color: Qt.rgba(0.22, 0.74, 0.97, 0.35)
                border.width: 2
            }

            Text {
                anchors.centerIn: parent
                text: String(modelData.number)
                color: "#f8fafc"
                font.family: "Segoe UI"
                font.pixelSize: 12
                font.bold: true
            }
        }
    }

    // Highlight Boxes & Edge-Clamped Callout Labels
    Repeater {
        model: root.callouts
        delegate: Item {
            anchors.fill: parent
            readonly property bool isBox: modelData.kind === "box" && (modelData.w > 0) && (modelData.h > 0)
            readonly property real tx: modelData.x
            readonly property real ty: modelData.y
            readonly property real tw: modelData.w || 0
            readonly property real th: modelData.h || 0
            readonly property bool placeBelow: ty < 64 && ty < (root.height / 2)

            // Target Highlight Box
            Rectangle {
                visible: isBox
                x: Math.max(4, tx - 8)
                y: Math.max(4, ty - 8)
                width: Math.max(0, Math.min(root.width - x - 4, tw + 16))
                height: Math.max(0, Math.min(root.height - y - 4, th + 16))
                radius: 8
                color: Qt.rgba(0.22, 0.74, 0.97, 0.12)
                border.color: root.accentColor
                border.width: 2.5
            }

            // Pointer Dot / Target Marker
            Rectangle {
                visible: !isBox
                width: 14
                height: 14
                radius: 7
                x: Math.max(4, Math.min(root.width - width - 4, tx - width / 2))
                y: Math.max(4, Math.min(root.height - height - 4, ty - height / 2))
                color: root.accentColor
                border.color: "#f8fafc"
                border.width: 2
                opacity: 0.95
            }

            // Smart Edge-Clamped Caption Bubble (OpenSky label.js pattern)
            Rectangle {
                id: bubble
                visible: (modelData.text || "").length > 0
                width: captionText.implicitWidth + 20
                height: captionText.implicitHeight + 12
                radius: 8
                color: "#0f172a"
                border.color: root.accentColor
                border.width: 1.5
                opacity: 0.95
                x: Math.max(8, Math.min(root.width - width - 8, (isBox ? tx + tw / 2 : tx) - width / 2))
                y: {
                    var targetY = isBox ? (ty + th + 14) : (placeBelow ? ty + 20 : ty - height - 20)
                    return Math.max(8, Math.min(root.height - height - 8, targetY))
                }

                Text {
                    id: captionText
                    anchors.centerIn: parent
                    text: modelData.text || ""
                    color: "#e0f2fe"
                    font.family: "Segoe UI"
                    font.pixelSize: 12
                    font.bold: true
                }
            }
        }
    }
}
