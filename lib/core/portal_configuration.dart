import 'package:flutter/services.dart';

import '../models/app_user.dart';

enum PortalBrand {
  leagueHub('League Hub', 'leaguehub.ca', 'league-hub'),
  hsl('HSL Portal', 'hsl.leaguehub.ca', 'hsl-portal'),
  fsl('FSL Portal', 'fsl.leaguehub.ca', 'fsl-portal');

  const PortalBrand(this.displayName, this.host, this.assetName);

  final String displayName;
  final String host;
  final String assetName;

  bool get isBranded => this != leagueHub;
  String get iconAssetPath => 'assets/brand/$assetName-app-icon-1024.png';

  String get iosBundleId => switch (this) {
        leagueHub => 'ca.jdbuilds.leaguehub',
        hsl => 'ca.jdbuilds.leaguehub.hsl',
        fsl => 'ca.jdbuilds.leaguehub.fsl',
      };

  String get androidApplicationId => switch (this) {
        leagueHub => 'com.leaguehub.league_hub',
        hsl => 'com.leaguehub.league_hub.hsl',
        fsl => 'com.leaguehub.league_hub.fsl',
      };

  String? get organizationId => switch (this) {
        leagueHub => null,
        hsl => 'silent-ice-hsl',
        fsl => 'silent-ice-fsl',
      };
}

class PortalConfiguration {
  const PortalConfiguration({
    required this.brand,
    this.configuredOrganizationId,
    this.configuredAppStoreId,
  });

  static const leagueHubAppStoreId = 6774679631;

  static final current = forFlavor(
    appFlavor,
    configuredOrganizationId: const String.fromEnvironment('PORTAL_ORG_ID'),
    configuredAppStoreId: const int.fromEnvironment('PORTAL_IOS_APP_STORE_ID'),
  );

  static PortalConfiguration forFlavor(
    String? flavor, {
    String? configuredOrganizationId,
    int? configuredAppStoreId,
  }) {
    final brand = switch (flavor) {
      null || 'leaguehub' => PortalBrand.leagueHub,
      'hsl' => PortalBrand.hsl,
      'fsl' => PortalBrand.fsl,
      _ => throw StateError('Unsupported app flavor: $flavor'),
    };

    return PortalConfiguration(
      brand: brand,
      configuredOrganizationId: configuredOrganizationId,
      configuredAppStoreId: configuredAppStoreId,
    );
  }

  final PortalBrand brand;
  final String? configuredOrganizationId;
  final int? configuredAppStoreId;

  bool get isConfigured =>
      !brand.isBranded || configuredOrganizationId == brand.organizationId;

  String? bundledCrestAssetForUrl(String? imageUrl) {
    if (!isConfigured) return null;

    final crestPath = switch (brand) {
      PortalBrand.leagueHub => null,
      PortalBrand.hsl => '/portal-hsl.png',
      PortalBrand.fsl => '/portal-fsl.png',
    };

    return crestPath != null &&
            imageUrl?.trim() == 'https://${brand.host}$crestPath'
        ? brand.iconAssetPath
        : null;
  }

  int? get appStoreId {
    if (!brand.isBranded) return leagueHubAppStoreId;

    final id = configuredAppStoreId;
    return id != null && id > 0 && id != leagueHubAppStoreId ? id : null;
  }

  bool allowsOrganization(String? organizationId) =>
      !brand.isBranded ||
      (isConfigured && organizationId == brand.organizationId);

  bool allowsUser(AppUser? user) =>
      user != null &&
      (!brand.isBranded || (user.isActive && allowsOrganization(user.orgId)));
}
