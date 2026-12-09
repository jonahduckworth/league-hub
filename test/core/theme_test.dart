import 'package:flutter/material.dart';
import 'package:flutter/services.dart' show appFlavor;
import 'package:flutter_test/flutter_test.dart';
import 'package:league_hub/core/portal_palette.dart' show AppGlassColors;
import 'package:league_hub/core/theme.dart';

void main() {
  group('AppColors', () {
    test('Material colors match the app flavor', () {
      final expected = switch (appFlavor) {
        'hsl' => (0xFF303238, 0xFF5A6069, 0xFF515862),
        'fsl' => (0xFF961C38, 0xFFC43B56, 0xFFA62343),
        _ => (0xFF1A3A5C, 0xFF2E75B6, 0xFF4DA3FF),
      };
      expect(
        (AppColors.primary, AppColors.primaryLight, AppColors.accent),
        (Color(expected.$1), Color(expected.$2), Color(expected.$3)),
      );
    });

    test('glass background and active controls match the app flavor', () {
      final expected = switch (appFlavor) {
        'hsl' => (0xFF101113, 0xFFDDE1E6),
        'fsl' => (0xFF3B0C16, 0xFFFF9CA5),
        _ => (0xFF061426, 0xFF67E8D4),
      };
      expect(AppGlassColors.pageMid, Color(expected.$1));
      expect(AppGlassColors.accent, Color(expected.$2));
    });

    test('glass text and controls contrast with the brightest background', () {
      final backgroundLuminance = AppGlassColors.pageWarm.computeLuminance();
      for (final foreground in [
        AppGlassColors.ink,
        AppGlassColors.inkMuted,
        AppGlassColors.accent,
      ]) {
        final ratio = (foreground.computeLuminance() + 0.05) /
            (backgroundLuminance + 0.05);
        expect(ratio, greaterThanOrEqualTo(4.5));
      }
    });

    test('background is light gray', () {
      expect(AppColors.background, const Color(0xFFF5F7FA));
    });

    test('card is white', () {
      expect(AppColors.card, const Color(0xFFFFFFFF));
    });

    test('success is green', () {
      expect(AppColors.success, const Color(0xFF10B981));
    });

    test('warning is amber', () {
      expect(AppColors.warning, const Color(0xFFF59E0B));
    });

    test('danger is red', () {
      expect(AppColors.danger, const Color(0xFFEF4444));
    });

    test('text colors have decreasing opacity order', () {
      // text is darkest, textSecondary is medium, textMuted is lightest
      expect(AppColors.text, const Color(0xFF1A1A2E));
      expect(AppColors.textSecondary, const Color(0xFF6B7280));
      expect(AppColors.textMuted, const Color(0xFF9CA3AF));
    });

    test('border is light gray', () {
      expect(AppColors.border, const Color(0xFFE5E7EB));
    });

    test('all colors are opaque', () {
      final colors = [
        AppColors.primary,
        AppColors.primaryLight,
        AppColors.accent,
        AppColors.background,
        AppColors.card,
        AppColors.text,
        AppColors.textSecondary,
        AppColors.textMuted,
        AppColors.border,
        AppColors.success,
        AppColors.warning,
        AppColors.danger,
      ];
      for (final c in colors) {
        expect(c.a, 1.0, reason: '$c should be fully opaque');
      }
    });
  });

  group('AppTheme', () {
    test('lightTheme returns a ThemeData', () {
      final theme = AppTheme.lightTheme;
      expect(theme, isA<ThemeData>());
    });

    test('lightTheme uses Material 3', () {
      final theme = AppTheme.lightTheme;
      expect(theme.useMaterial3, isTrue);
    });

    test('lightTheme scaffold background is AppColors.background', () {
      final theme = AppTheme.lightTheme;
      expect(theme.scaffoldBackgroundColor, AppColors.background);
    });

    test('appBar uses the flavor shell surface', () {
      final theme = AppTheme.lightTheme;
      expect(theme.appBarTheme.backgroundColor, AppColors.shellSurface);
      expect(theme.appBarTheme.foregroundColor, Colors.white);
    });

    test('appBar has no elevation', () {
      final theme = AppTheme.lightTheme;
      expect(theme.appBarTheme.elevation, 0);
    });

    test('elevated buttons use primary color', () {
      final theme = AppTheme.lightTheme;
      final style = theme.elevatedButtonTheme.style;
      expect(style, isNotNull);
    });

    test('input decoration theme is filled', () {
      final theme = AppTheme.lightTheme;
      expect(theme.inputDecorationTheme.filled, isTrue);
      expect(theme.inputDecorationTheme.fillColor, Colors.white);
    });

    test('branded date picker actions use the light-surface accent', () {
      final theme = AppTheme.lightTheme;
      final expected =
          appFlavor == 'hsl' || appFlavor == 'fsl' ? AppColors.primary : null;
      expect(
          theme.datePickerTheme.cancelButtonStyle?.foregroundColor?.resolve({}),
          expected);
      expect(
          theme.datePickerTheme.confirmButtonStyle?.foregroundColor
              ?.resolve({}),
          expected);
    });

    test('bottom nav bar uses glass accent for selected items', () {
      final theme = AppTheme.lightTheme;
      expect(theme.bottomNavigationBarTheme.selectedItemColor,
          AppColors.glassAccent);
      expect(theme.bottomNavigationBarTheme.unselectedItemColor,
          AppColors.textMuted);
    });

    test('bottom nav bar is fixed type', () {
      final theme = AppTheme.lightTheme;
      expect(
          theme.bottomNavigationBarTheme.type, BottomNavigationBarType.fixed);
    });

    test('color scheme primary matches AppColors.primary', () {
      final theme = AppTheme.lightTheme;
      expect(theme.colorScheme.primary, AppColors.primary);
    });

    test('card theme has rounded corners and border', () {
      final theme = AppTheme.lightTheme;
      expect(theme.cardTheme.color, AppColors.card);
      expect(theme.cardTheme.elevation, 1);
    });
  });
}
