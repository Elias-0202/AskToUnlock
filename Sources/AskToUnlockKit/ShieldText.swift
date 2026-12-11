import Foundation

/// 屏蔽页的版面和字体都是系统固定的，只能换字。想要好看一点的英文，就把字母换成 Unicode 的花体字母。
public enum ShieldText {
    /// A–Z、a–z 换成数学粗体花体（U+1D4D0 起，连号没有缺字）；数字和标点原样。中文没有对应的字形，会原样显示。
    public static func fancy(_ s: String) -> String {
        String(String.UnicodeScalarView(s.unicodeScalars.map { u in
            switch u.value {
            case 0x41...0x5A: return Unicode.Scalar(0x1D4D0 + u.value - 0x41)!
            case 0x61...0x7A: return Unicode.Scalar(0x1D4EA + u.value - 0x61)!
            default: return u
            }
        }))
    }

    /// 数字没有花体，跟花体字母放在一起很突兀；小数字拼成英文单词再走 `fancy`。
    public static func word(_ n: Int) -> String {
        let w = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten",
                 "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen", "twenty"]
        if n >= 0, n < w.count { return w[n] }
        switch n {
        case 30: return "thirty"
        case 45: return "forty-five"
        case 60: return "sixty"
        default: return String(n)
        }
    }
}
