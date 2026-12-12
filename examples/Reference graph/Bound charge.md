# Bound charge

> Start with the [[#Graph exercise]] below. Keep this note and **Polarized sphere.md** in the same folder.

## Polarization

**Definition 2.1.** The polarization $\mathbf P$ is the electric dipole moment per unit volume, averaged over many molecules.

@#def{2.1}

Take a volume $V$ entirely inside a dielectric, with the area vector pointing outwards. By @def{2.1}, the net bound charge inside is

$$
Q_{\mathrm b}(V) = -\oint_{\partial V} \mathbf P \cdot \mathrm d\mathbf S. \tag{2.12}
$$

## Volume charge

Apply the divergence theorem to @{2.12}. Since the volume is arbitrary, the bound charge density is

$$
\rho_{\mathrm b} = -\nabla\cdot\mathbf P. \tag{2.13}
$$

At an abrupt boundary, also account for [[Polarized sphere#Surface charge|surface charge]].

## Electric displacement

Gauss’s law includes free charge and bound charge.

$$
\varepsilon_0\nabla\cdot\mathbf E = \rho_{\mathrm f} + \rho_{\mathrm b}. \tag{2.16}
$$

Substitute @{2.13} into @{2.16} and collect the polarization term on the left.

$$
\nabla\cdot(\varepsilon_0\mathbf E + \mathbf P) = \rho_{\mathrm f}. \tag{2.17}
$$

This motivates the definition $\mathbf D = \varepsilon_0\mathbf E + \mathbf P$. In [[Polarized sphere#Inside the sphere]], the polarization is uniform. What happens to the bound charge in that case?

## Graph exercise

1. Open the reference graph in a new tab. Look for `2.13` and compare the sections that cite it.
2. Return to [[#Electric displacement]]. Preview the first reference in the substitution step. Expand its context, click the earlier equation, then use **Back** inside the preview.
3. Click the number beside the displayed charge-density equation under [[#Volume charge]]. Choose **Same folder** in **Citations** to find the example in the other note.
