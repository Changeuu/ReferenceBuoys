# A uniformly polarized sphere

## Inside the sphere

A sphere of radius $R$ has a prescribed uniform polarization $\mathbf P=P_0\hat{\mathbf z}$ and is surrounded by vacuum. There is no free charge. See @def{Bound charge}{2.1} for the meaning of polarization.

Applying @{Bound charge}{2.13} for $r<R$ gives

$$
\rho_{\mathrm b} = -\nabla\cdot(P_0\hat{\mathbf z}) = 0. \tag{3.1}
$$

This agrees with @{Bound charge}{2.12} for any closed region strictly inside the sphere. The boundary at $r=R$ still matters.

## Surface charge

At the interface with vacuum the bound surface charge density is the outward normal component of the polarization. Let $\theta$ be the angle from the positive $z$ axis.

$$
\sigma_{\mathrm b} = \mathbf P\cdot\hat{\mathbf r} = P_0\cos\theta. \tag{3.2}
$$

The two poles have opposite signs even though @{3.1} vanishes throughout the interior.

## Charge balance

Integrating @{3.2} over the surface gives

$$
Q_{\mathrm{surface}}=2\pi R^2P_0\int_0^\pi \cos\theta\sin\theta\,\mathrm d\theta=0. \tag{3.3}
$$

Combining @{3.1} and @{3.3}, the net bound charge vanishes. Each hemisphere can still carry a nonzero surface charge. Compare [[#Surface charge]] with [[Bound charge#Volume charge]].

Try previewing @{Bound charge}{2.13}, then follow the local reference inside its context. It should open equation 2.12 from **Bound charge**, while this page stays in place.
