import 'package:flutter/services.dart';

// Each binary has one flavor, so shared const widgets can use brand colors.
const _isHsl = appFlavor == 'hsl';
const _isFsl = appFlavor == 'fsl';

abstract final class AppColors {
  static const Color primary = Color(
    _isHsl
        ? 0xFF303238
        : _isFsl
            ? 0xFF961C38
            : 0xFF1A3A5C,
  );
  static const Color primaryLight = Color(
    _isHsl
        ? 0xFF5A6069
        : _isFsl
            ? 0xFFC43B56
            : 0xFF2E75B6,
  );
  static const Color accent = Color(
    _isHsl
        ? 0xFF515862
        : _isFsl
            ? 0xFFA62343
            : 0xFF4DA3FF,
  );
  static const Color background = Color(0xFFF5F7FA);
  static const Color card = Color(0xFFFFFFFF);
  static const Color text = Color(0xFF1A1A2E);
  static const Color textSecondary = Color(0xFF6B7280);
  static const Color textMuted = Color(0xFF9CA3AF);
  static const Color border = Color(0xFFE5E7EB);
  static const Color success = Color(0xFF10B981);
  static const Color warning = Color(0xFFF59E0B);
  static const Color danger = Color(0xFFEF4444);
  static const Color shellSurface = Color(
    _isHsl
        ? 0xFF080809
        : _isFsl
            ? 0xFF26090F
            : 0xFF050606,
  );
  static const Color glassAccent = AppGlassColors.accent;
}

abstract final class AppGlassColors {
  static const Color pageTop = Color(
    _isHsl
        ? 0xFF050506
        : _isFsl
            ? 0xFF20080D
            : 0xFF02050B,
  );
  static const Color pageMid = Color(
    _isHsl
        ? 0xFF101113
        : _isFsl
            ? 0xFF3B0C16
            : 0xFF061426,
  );
  static const Color pageWarm = Color(
    _isHsl
        ? 0xFF1B1C1F
        : _isFsl
            ? 0xFF530F1F
            : 0xFF0B2140,
  );
  static const Color pageBottom = Color(
    _isHsl
        ? 0xFF040405
        : _isFsl
            ? 0xFF17060B
            : 0xFF01030A,
  );
  static const Color glowTop = Color(
    _isHsl
        ? 0x169DA4AC
        : _isFsl
            ? 0x24D22945
            : 0x24177BFF,
  );
  static const Color glowMid = Color(
    _isHsl
        ? 0x004D5158
        : _isFsl
            ? 0x008B1227
            : 0x000B65FF,
  );
  static const Color glowBottom = Color(
    _isHsl
        ? 0x125D646D
        : _isFsl
            ? 0x1CD2284B
            : 0x163CE7F4,
  );
  static const Color shadeLeft = Color(
    _isHsl
        ? 0x000F1012
        : _isFsl
            ? 0x003B0C16
            : 0x00061528,
  );
  static const Color shadeCenter = Color(
    _isHsl
        ? 0x1F23252A
        : _isFsl
            ? 0x302A0912
            : 0x2608172B,
  );
  static const Color shadeRight = Color(
    _isHsl
        ? 0x00050506
        : _isFsl
            ? 0x0020080D
            : 0x0002050B,
  );
  static const Color ink = Color(
    _isHsl
        ? 0xFFF7F8FA
        : _isFsl
            ? 0xFFFFF6F7
            : 0xFFF7FAF8,
  );
  static const Color inkSecondary = Color(
    _isHsl
        ? 0xFFD0D3D8
        : _isFsl
            ? 0xFFE8D2D6
            : 0xFFC8D3CC,
  );
  static const Color inkMuted = Color(
    _isHsl
        ? 0xFFAAAEB6
        : _isFsl
            ? 0xFFC8ACB1
            : 0xFF8FA09A,
  );
  static const Color accent = Color(
    _isHsl
        ? 0xFFDDE1E6
        : _isFsl
            ? 0xFFFF9CA5
            : 0xFF67E8D4,
  );
  static const Color selection = Color(
    _isHsl
        ? 0x33DDE1E6
        : _isFsl
            ? 0x33FF9CA5
            : 0x3367E8D4,
  );
  static const Color filterSelection =
      _isHsl || _isFsl ? selection : Color(0x3324DCCB);
  static const Color dropdownSurface = Color(
    _isHsl
        ? 0xFF222326
        : _isFsl
            ? 0xFF47101D
            : 0xFF132238,
  );
  static const Color navigationSurface = Color(
    _isHsl
        ? 0xE618191B
        : _isFsl
            ? 0xE6370D17
            : 0xE6132030,
  );
  static const Color gold = Color(0xFFF4C96B);
  static const Color rose = Color(0xFFFF7C8E);
  static const Color border = Color(0x33FFFFFF);
}

abstract final class DashboardColors {
  static const Color scheduleInk = Color(
    _isHsl
        ? 0xFF202328
        : _isFsl
            ? 0xFF42101B
            : 0xFF061D3A,
  );
  static const Color scheduleMutedInk = Color(
    _isHsl
        ? 0xFF454B54
        : _isFsl
            ? 0xFF702436
            : 0xFF34516F,
  );
  static const Color scheduleBorder = Color(
    _isHsl
        ? 0x805F6670
        : _isFsl
            ? 0x809B3149
            : 0x803A5875,
  );
  static const Color calendarSurface = Color(
    _isHsl
        ? 0xFFE7EAEE
        : _isFsl
            ? 0xFFFCE3E7
            : 0xFFDCEAFF,
  );
  static const Color calendarInk = Color(
    _isHsl
        ? 0xFF414752
        : _isFsl
            ? 0xFFA62343
            : 0xFF1D5A9E,
  );
  static const List<Color> profileArtworkTint = [
    Color(
      _isHsl
          ? 0xD9141518
          : _isFsl
              ? 0xD9370D17
              : 0xD9071428,
    ),
    Color(
      _isHsl
          ? 0xA625272C
          : _isFsl
              ? 0xA6521020
              : 0xA6081C35,
    ),
    Color(
      _isHsl
          ? 0x330A0B0C
          : _isFsl
              ? 0x331C070D
              : 0x33020A14,
    ),
  ];
}
