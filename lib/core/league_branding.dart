import '../models/league.dart';
import 'portal_configuration.dart';

String headerLeagueLabel(League? league, {String? organizationName}) =>
    league?.name ??
    organizationName ??
    PortalConfiguration.current.brand.displayName;

League? resolveHeaderLeague(List<League> leagues, String? selectedLeagueId) {
  if (leagues.isEmpty) return null;
  if (selectedLeagueId == null) return leagues.first;

  for (final league in leagues) {
    if (league.id == selectedLeagueId) return league;
  }

  return leagues.first;
}
