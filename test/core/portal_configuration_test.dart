import 'package:flutter_test/flutter_test.dart';
import 'package:league_hub/core/portal_configuration.dart';
import 'package:league_hub/models/app_user.dart';
import 'package:league_hub/navigation/route_guard.dart';

const _hsl = PortalConfiguration(
  brand: PortalBrand.hsl,
  configuredOrganizationId: 'silent-ice-hsl',
);

AppUser _user({
  required UserRole role,
  required String? orgId,
  bool isActive = true,
}) =>
    AppUser(
      id: 'user-1',
      email: 'member@example.com',
      displayName: 'League member',
      role: role,
      orgId: orgId,
      hubIds: [],
      teamIds: [],
      createdAt: DateTime.utc(2026),
      isActive: isActive,
    );

void main() {
  test('bundled crests match the configured portal and exact built-in URL', () {
    const hslUrl = 'https://hsl.leaguehub.ca/portal-hsl.png';
    const fslUrl = 'https://fsl.leaguehub.ca/portal-fsl.png';
    const fsl = PortalConfiguration(
      brand: PortalBrand.fsl,
      configuredOrganizationId: 'silent-ice-fsl',
    );

    expect(_hsl.bundledCrestAssetForUrl(hslUrl), PortalBrand.hsl.iconAssetPath);
    expect(fsl.bundledCrestAssetForUrl(fslUrl), PortalBrand.fsl.iconAssetPath);
    expect(_hsl.bundledCrestAssetForUrl(fslUrl), isNull);
    expect(fsl.bundledCrestAssetForUrl(hslUrl), isNull);
    expect(_hsl.bundledCrestAssetForUrl(null), isNull);
    expect(
      _hsl.bundledCrestAssetForUrl('https://example.com/portal-hsl.png'),
      isNull,
    );
    expect(
      _hsl.bundledCrestAssetForUrl('https://hsl.leaguehub.ca/team-logo.png'),
      isNull,
    );
    expect(
      PortalConfiguration.forFlavor('hsl').bundledCrestAssetForUrl(hslUrl),
      isNull,
    );
    expect(
      PortalConfiguration.forFlavor('leaguehub')
          .bundledCrestAssetForUrl(hslUrl),
      isNull,
    );
  });

  test('null and explicit default flavor keep the original store identity', () {
    for (final flavor in [null, 'leaguehub']) {
      final config = PortalConfiguration.forFlavor(flavor);
      expect(config.brand, PortalBrand.leagueHub);
      expect(config.isConfigured, isTrue);
      expect(config.brand.iosBundleId, 'ca.jdbuilds.leaguehub');
      expect(config.brand.androidApplicationId, 'com.leaguehub.league_hub');
      expect(config.appStoreId, PortalConfiguration.leagueHubAppStoreId);
      expect(config.allowsOrganization('jphl'), isTrue);
    }
  });

  test('unrecognized flavors and missing or mismatched org IDs fail closed',
      () {
    expect(() => PortalConfiguration.forFlavor('typo'), throwsStateError);
    for (final brand in [PortalBrand.hsl, PortalBrand.fsl]) {
      final correct = brand.organizationId;
      for (final orgId in [null, '', 'jphl', 'another-portal']) {
        final config = PortalConfiguration(
          brand: brand,
          configuredOrganizationId: orgId,
        );
        expect(config.isConfigured, isFalse);
        expect(config.allowsOrganization(correct), isFalse);
      }
      final config = PortalConfiguration(
        brand: brand,
        configuredOrganizationId: correct,
      );
      expect(config.isConfigured, isTrue);
      expect(config.allowsOrganization(correct), isTrue);
      expect(config.allowsOrganization(null), isFalse);
    }
  });

  for (final role in UserRole.values) {
    test('${role.name} must be active and belong to the branded org', () {
      final ownOrgUser = _user(role: role, orgId: 'silent-ice-hsl');
      final otherOrgUser = _user(role: role, orgId: 'silent-ice-fsl');
      final inactiveUser =
          _user(role: role, orgId: 'silent-ice-hsl', isActive: false);
      expect(_hsl.allowsUser(ownOrgUser), isTrue);
      expect(_hsl.allowsUser(otherOrgUser), isFalse);
      expect(_hsl.allowsUser(inactiveUser), isFalse);
      for (final user in [otherOrgUser, inactiveUser, null]) {
        expect(
          routeRedirectForAuthState(
            isLoggedIn: true,
            location: '/announcements/example',
            user: user,
            portal: _hsl,
          ),
          Uri(
            path: portalAccessPath,
            queryParameters: {'redirect': '/announcements/example'},
          ).toString(),
        );
      }
    });
  }

  test('password-only portal sign-in stays on login until scope exchange', () {
    expect(
      routeRedirectForAuthState(
        isLoggedIn: true,
        location: '/login',
        user: null,
        requestedAfterLogin: '/announcements/example',
        portal: _hsl,
      ),
      isNull,
    );
  });

  test('an invited user can finish creating a verified portal profile', () {
    expect(
      routeRedirectForAuthState(
        isLoggedIn: true,
        location: '/accept-invite',
        user: null,
        portal: _hsl,
      ),
      isNull,
    );
    expect(
      routeRedirectForAuthState(
        isLoggedIn: true,
        location: portalAccessPath,
        requestedAfterLogin: '/announcements/example',
        user: _user(role: UserRole.staff, orgId: 'silent-ice-hsl'),
        portal: _hsl,
      ),
      '/announcements/example',
    );
  });

  test('branded portals keep their launcher icon on direct settings links', () {
    for (final brand in [PortalBrand.hsl, PortalBrand.fsl]) {
      final user = _user(role: UserRole.staff, orgId: brand.organizationId);
      final portal = PortalConfiguration(
        brand: brand,
        configuredOrganizationId: brand.organizationId,
      );
      expect(
        routeRedirectForAuthState(
          isLoggedIn: true,
          location: '/settings/app-icon',
          user: user,
          portal: portal,
        ),
        '/settings',
      );
    }
    expect(
      routeRedirectForAuthState(
        isLoggedIn: true,
        location: '/settings/app-icon',
        user: _user(role: UserRole.staff, orgId: 'jphl'),
      ),
      isNull,
    );
  });
}
