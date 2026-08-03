import SwiftUI
import AVFoundation

/// Hosts the capture session's preview layer.
///
/// The layer belongs to `CameraSession` so that rotation handling lives in one
/// place; this view just gives it somewhere to draw.
struct CameraPreviewView: UIViewRepresentable {
    let previewLayer: AVCaptureVideoPreviewLayer

    func makeUIView(context: Context) -> PreviewHostView {
        let view = PreviewHostView()
        view.backgroundColor = .black
        view.attach(previewLayer)
        return view
    }

    func updateUIView(_ uiView: PreviewHostView, context: Context) {
        uiView.attach(previewLayer)
    }

    /// A plain `UIView` that keeps the preview layer matched to its bounds.
    /// Resizing happens in `layoutSubviews` without implicit animation, so
    /// rotation does not smear the preview.
    final class PreviewHostView: UIView {
        private weak var previewLayer: AVCaptureVideoPreviewLayer?

        func attach(_ layer: AVCaptureVideoPreviewLayer) {
            guard previewLayer !== layer else { return }
            previewLayer?.removeFromSuperlayer()
            self.layer.addSublayer(layer)
            previewLayer = layer
            setNeedsLayout()
        }

        override func layoutSubviews() {
            super.layoutSubviews()
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            previewLayer?.frame = bounds
            CATransaction.commit()
        }
    }
}
