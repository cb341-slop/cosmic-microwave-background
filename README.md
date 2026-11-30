# Inside the Planck Sky

An interactive view of the cosmic microwave background (CMB), built with the Planck 2015 SMICA temperature map.

Inspired by Damien P. George’s original visualization, which projects the CMB onto a sphere and shows it from the outside, as if looking in on the observable universe. [thecmb.org](http://thecmb.org/)

Here, you look out from the center of the sphere in any direction, much as ESA’s Planck probe scanned the sky from its position near Sun–Earth L2. [ESA’s Planck mission overview](https://www.esa.int/Science_Exploration/Space_Science/Planck/Operating_Planck)

## Run locally

```sh
python3 -m http.server 8000 --bind 127.0.0.1
```

Open [localhost:8000](http://localhost:8000/).

## References

- [ESA’s interactive 3D model of Planck](https://scifleet.esa.int/model/planck/)
- [Planck spacecraft design paper](https://doi.org/10.1051/0004-6361/200912983)
- [Planck 2015 SMICA temperature map](https://irsa.ipac.caltech.edu/data/Planck/release_2/all-sky-maps/cmbpreviews/COM_CMB_IQU-smica-field-Int_2048_R2.01_full/index.html) and [CMB mapmaking paper](https://doi.org/10.1051/0004-6361/201525936)
