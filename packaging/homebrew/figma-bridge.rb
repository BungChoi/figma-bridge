require "language/node"

class FigmaBridge < Formula
  desc "Self-hosted local MCP bridge connecting Gemini CLI to Figma Desktop"
  homepage "https://github.com/BungChoi/figma-bridge"
  url "__TARBALL_URL__"
  sha256 "__SHA256__"
  version "__VERSION__"
  license "MIT"

  depends_on "node"

  def install
    system "npm", "install", *std_npm_args(prefix: libexec)
    bin.install_symlink Dir["#{libexec}/bin/*"]
  end

  def caveats
    <<~EOS
      To register figma-bridge in Gemini CLI and locate the Figma Desktop plugin:
        figma-bridge setup

      Then verify your environment with:
        figma-bridge doctor
    EOS
  end

  test do
    assert_match version.to_s, shell_output("#{bin}/figma-bridge --version")
    assert_match "Commands:", shell_output("#{bin}/figma-bridge --help")
  end
end
