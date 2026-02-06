import type { SVGAttributes } from "react";

type RadialGradientProps = SVGAttributes<SVGGradientElement> & {
  id?: string;
  cx?: string | number;
  cy?: string | number;
  r?: string | number;
  gradientUnits?: string;
  gradientTransform?: string;
};

declare module "react/jsx-runtime" {
  namespace JSX {
    interface IntrinsicElements {
      radialGradient: RadialGradientProps;
    }
  }
}

declare module "react/jsx-dev-runtime" {
  namespace JSX {
    interface IntrinsicElements {
      radialGradient: RadialGradientProps;
    }
  }
}
