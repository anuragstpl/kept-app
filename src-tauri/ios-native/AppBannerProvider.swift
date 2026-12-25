import GoogleMobileAds
import UIKit

/// The AdMob banner, compiled into the iOS app target (Google's SDK is a binary
/// xcframework that can only be linked there). The mobilekit plugin finds this
/// class by name and calls `show:` / `hide`.
///
/// Kept never asks for tracking permission (no App Tracking Transparency prompt) and asks
/// AdMob for non-personalised ads only, so ads never depend on who you are.
@objc(AppBannerProvider)
public class AppBannerProvider: NSObject {
  private static var banner: BannerView?
  private static var started = false

  /// options: adUnitId (String), host (UIView), root (UIViewController), background (UIColor),
  /// nonPersonalized (NSNumber). Returns the banner height in points, or 0 if not shown.
  @objc(show:)
  public static func show(_ options: NSDictionary) -> NSNumber {
    guard let host = options["host"] as? UIView,
      let unitId = options["adUnitId"] as? String
    else { return 0 }
    if !started {
      started = true
      MobileAds.shared.start(completionHandler: nil)
    }
    if banner == nil {
      let width = host.frame.inset(by: host.safeAreaInsets).width
      let view = BannerView(adSize: currentOrientationAnchoredAdaptiveBanner(width: width))
      view.adUnitID = unitId
      view.rootViewController = options["root"] as? UIViewController
      view.translatesAutoresizingMaskIntoConstraints = false
      host.addSubview(view)
      NSLayoutConstraint.activate([
        view.bottomAnchor.constraint(equalTo: host.safeAreaLayoutGuide.bottomAnchor),
        view.centerXAnchor.constraint(equalTo: host.centerXAnchor),
      ])
      let request = Request()
      if (options["nonPersonalized"] as? NSNumber)?.boolValue ?? true {
        let extras = Extras()
        extras.additionalParameters = ["npa": "1"]
        request.register(extras)
      }
      view.load(request)
      banner = view
    }
    if let color = options["background"] as? UIColor {
      banner?.backgroundColor = color
    }
    banner?.isHidden = false
    host.layoutIfNeeded()
    return NSNumber(value: Double(banner?.adSize.size.height ?? 0))
  }

  @objc(hide)
  public static func hide() {
    banner?.isHidden = true
  }
}
